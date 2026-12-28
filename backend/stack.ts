import { DockgeServer } from "./dockge-server";
import fs, { promises as fsAsync } from "fs";
import { createHash, randomUUID } from "crypto";
import { log } from "./log";
import yaml from "yaml";
import { DockgeSocket, fileExists, ValidationError } from "./util-server";
import { cleanTags } from "./validation";
import path from "path";
import {
    acceptedComposeFileNames,
    acceptedComposeOverrideFileNames,
    DEFAULT_COMPOSE_OVERRIDE_FILE_NAME,
    COMBINED_TERMINAL_COLS,
    COMBINED_TERMINAL_ROWS,
    CREATED_FILE,
    CREATED_STACK,
    EXITED, getCombinedTerminalName,
    getComposeTerminalName, getContainerTerminalName,
    getContainerLogName,
    RUNNING, RUNNING_AND_EXITED, UNHEALTHY,
    TERMINAL_ROWS, UNKNOWN,
    sleep,
    normalizeStackName,
    STACK_NAME_PATTERN
} from "../common/util-common";
import { InteractiveTerminal, Terminal } from "./terminal";
import childProcessAsync from "promisify-child-process";
import { Settings } from "./settings";
import { ImageRepository } from "./image-repository";
import { AutoUpdatePolicy, SimpleStackData, StackData, ServiceData, StatsData, NotificationEvent } from "../common/types";
import { ComposeDocument, setAutoUpdateInYAML } from "../common/compose-document";
import { LABEL_STATUS_IGNORE, LABEL_IMAGEUPDATES_CHECK, LABEL_IMAGEUPDATES_IGNORE } from "../common/compose-labels";
import { NotificationManager } from "./notification-manager";
import { SELF_HAND_OFF_NOTE, SelfStack, SelfStackError } from "./self-stack";
import { UpdateHistory, UpdateRun } from "./update-history";
import { UpdateTrigger } from "../common/types";
import { Trash } from "./trash";
import { findMatchingTags, ImageTagMatch, ImageVersion, imageVersionFromInspect } from "./image-version";

/** The most log lines readLogs() reads per container */
export const MAX_LOG_TAIL = 2000;

/** What a save from a stale page is refused with */
export const STALE_EDIT_MESSAGE = "This changed on another device, reload to see it";

/** The most log text readLogs() hands back, in characters; the oldest is cut */
const MAX_LOG_BYTES = 256 * 1024;

export class Stack {

    name: string;
    protected _status: number = UNKNOWN;
    protected _composeYAML?: string;
    protected _composeENV?: string;
    protected _configFilePath?: string;
    protected _composeFileName: string = "compose.yaml";

    /**
     * The override file docker compose merges over the main one, if this stack
     * has one. Held apart from the compose file: Dockge writes it back verbatim
     * and never parses it for services, the way the main file is parsed.
     */
    protected _composeOverrideFileName: string | undefined = undefined;

    protected _composeOverrideYAML: string | undefined = undefined;
    protected _composeDocument: ComposeDocument | undefined = undefined;
    protected _unhealthy: boolean = false;
    protected _imageUpdatesAvailable: boolean = false;
    protected _imageCheckConclusive: boolean = false;
    protected _imageChecksOptedOut: boolean = false;
    protected _recreateNecessary: boolean = false;
    protected _services: Map<string, ServiceData> = new Map();
    protected server: DockgeServer;
    protected _firstUpdate: boolean = true;
    protected _tags: string[] = [];
    protected _tagsLoaded: boolean = false;
    protected _resolvedPath?: string;

    protected combinedTerminal? : Terminal;

    protected static managedStackList: Map<string, Stack> = new Map();

    protected static imageRepository : ImageRepository = new ImageRepository();

    /**
     * Invalidate a stack from the cache.
     * This forces the stack to be re-read from disk on next access.
     * @param stackName The name of the stack to invalidate
     */
    static invalidateCache(stackName: string) : void {
        this.managedStackList.delete(stackName);
    }

    /**
     * In-flight saves, by stack name, so that two of them never overlap.
     */
    protected static saveLocks : Map<string, Promise<unknown>> = new Map();

    /**
     * Run something with a given stack's save lock held.
     *
     * Queued behind whatever is already saving that stack, whether it succeeds
     * or fails, so one bad save does not wedge the stack for good.
     * @param stackName The stack to lock
     * @param fn What to run while holding it
     */
    protected static withSaveLock<T>(stackName : string, fn : () => Promise<T>) : Promise<T> {
        const previous = Stack.saveLocks.get(stackName) ?? Promise.resolve();

        // Both handlers are fn: the next save runs whichever way the last one went
        const result = previous.then(fn, fn);

        // Stored in a form that never rejects, so a failed save waited on by
        // nothing does not surface as an unhandled rejection
        const guarded = result.catch(() => {});
        Stack.saveLocks.set(stackName, guarded);

        guarded.then(() => {
            // Only if nothing else has queued up behind us in the meantime
            if (Stack.saveLocks.get(stackName) === guarded) {
                Stack.saveLocks.delete(stackName);
            }
        });

        return result;
    }

    /**
     * Forget the compose file and .env this stack read from disk, so the next
     * read picks up whatever is there now.
     *
     * Separate from invalidateCache(): that drops the whole Stack and with it
     * the status and service data, which is a good deal more expensive to
     * rebuild than re-reading two small files.
     */
    clearFileCache() : void {
        this._composeYAML = undefined;
        this._composeENV = undefined;
        this._composeDocument = undefined;

        // Left stale, a cached Stack would report no override for a stack that
        // has one, and the next save would send "" back and delete the file. The
        // name goes too: an override added on disk since may use another of the
        // names docker accepts.
        this._composeOverrideYAML = undefined;
        this._composeOverrideFileName = undefined;
    }

    /**
     * A short fingerprint of a stack's editable files.
     * @param composeYAML The compose file
     * @param composeENV The .env
     * @param composeOverrideYAML The override file
     * @returns Hex digest, the same for the same contents
     */
    static revisionOf(composeYAML : string, composeENV : string, composeOverrideYAML : string) : string {
        return createHash("sha256")
            .update(JSON.stringify([ composeYAML, composeENV, composeOverrideYAML ]))
            .digest("hex")
            .substring(0, 16);
    }

    /**
     * The fingerprint of the files as this Stack holds them.
     */
    get revision() : string {
        return Stack.revisionOf(this.composeYAML, this.composeENV, this.composeOverrideYAML);
    }

    /**
     * Refuse a save made from a page that loaded an older copy.
     *
     * Read fresh from disk, so a save from another browser, or an edit made
     * outside Dockge, counts. Nothing is checked when no revision is given:
     * the API, the MCP tools and older browsers do not send one.
     * @param expected The revision the page loaded
     * @throws ValidationError when the files have changed since
     */
    protected checkRevision(expected : string | undefined) : void {
        if (expected === undefined) {
            return;
        }

        const onDisk = new Stack(this.server, this.name);
        if (onDisk.revision !== expected) {
            throw new ValidationError(STALE_EDIT_MESSAGE);
        }
    }

    static notificationManager: NotificationManager = new NotificationManager();

    constructor(server: DockgeServer, name: string, composeYAML?: string, composeENV?: string) {
        this.name = name;
        this.server = server;
        this._composeYAML = composeYAML;
        this._composeENV = composeENV;

        // Check if compose file name is different from compose.yaml
        for (const filename of acceptedComposeFileNames) {
            if (fs.existsSync(path.join(this.path, filename))) {
                this._composeFileName = filename;
                break;
            }
        }
    }

    async getData(endpoint : string) : Promise<StackData> {

        // Since we have multiple agents now, embed primary hostname in the stack object too.
        let primaryHostname = await Settings.get("primaryHostname");
        if (!primaryHostname) {
            if (!endpoint) {
                primaryHostname = "localhost";
            } else {
                // Use the endpoint as the primary hostname
                try {
                    primaryHostname = (new URL("https://" + endpoint).hostname);
                } catch (e) {
                    // Just in case if the endpoint is in a incorrect format
                    primaryHostname = "localhost";
                }
            }
        }

        const simpleData = this.getSimpleData(endpoint);
        return {
            ...simpleData,
            composeYAML: this.composeYAML,
            composeENV: this.composeENV,
            composeOverrideYAML: this.composeOverrideYAML,
            composeOverrideFileName: this.composeOverrideFileName,
            revision: this.revision,
            primaryHostname,
            services: Object.fromEntries(this._services),
        };
    }

    getSimpleData(endpoint : string) : SimpleStackData {
        return {
            name: this.name,
            status: this._status,
            started: this.isStarted,
            recreateNecessary: this._recreateNecessary,
            imageUpdatesAvailable: this._imageUpdatesAvailable,
            tags: this.tags,
            autoUpdate: this.autoUpdate,
            isManagedByDockge: this.isManagedByDockge,
            composeFileName: this._composeFileName,
            endpoint
        };
    }

    /**
     * The stack's services as of the last refresh, by name.
     */
    get services() : Map<string, ServiceData> {
        return this._services;
    }

    /**
     * Read the services of a stack nothing has refreshed yet.
     *
     * A running stack's status comes from `docker compose ls`, which says
     * nothing about its services, so they are only there once something has
     * asked for them; just after startup, nothing has. Anything that has been
     * refreshed is left as it is.
     *
     * Only for a stack in the stacks folder: one docker compose runs from
     * elsewhere has no folder here to read it in, so the read would only fail,
     * every time, since such a stack is made afresh for each stack list.
     */
    async loadServicesIfMissing() {
        if (this._firstUpdate && this.isManagedByDockge) {
            await this.updateData();
        }
    }

    get isManagedByDockge() : boolean {
        return fs.existsSync(this.path) && fs.statSync(this.path).isDirectory();
    }

    get status() : number {
        return this._status;
    }

    get isStarted(): boolean {
        return this._status == RUNNING || this._status == RUNNING_AND_EXITED || this._status == UNHEALTHY;
    }

    /**
     * Whether any of this stack's services runs an image the registry has a
     * newer one for, as of the last check.
     */
    get imageUpdatesAvailable(): boolean {
        return this._imageUpdatesAvailable;
    }

    /**
     * Whether a service runs an image other than the one its compose file names,
     * which "docker compose up" would put right.
     */
    get recreateNecessary(): boolean {
        return this._recreateNecessary;
    }

    /**
     * Whether the last check managed to compare every image it was asked to
     * against its registry.
     *
     * False says the answer is "we do not know", not "there is nothing new": a
     * registry that could not be reached leaves nothing flagged for reasons
     * that have nothing to do with the images being current.
     *
     * A service whose checks are switched off is not a failure and does not
     * count here - see imageChecksOptedOut.
     */
    get imageCheckConclusive(): boolean {
        return this._imageCheckConclusive;
    }

    /**
     * Whether at least one service asked not to be checked, via
     * dockge.imageupdates.check=false.
     *
     * Those services are left out of the stack's verdict entirely: the label is
     * an instruction, not a failed lookup, so honouring it means neither
     * flagging an update nor pulling "just in case".
     */
    get imageChecksOptedOut(): boolean {
        return this._imageChecksOptedOut;
    }

    /**
     * Whether the compose file names a service that has no container at all,
     * which only bringing the stack up can put right.
     *
     * A service that is meant to have no container does not count: one kept
     * behind a compose profile, or one scaled to zero. Bringing the stack up
     * would not create those either, so treating them as missing would pull the
     * stack on every single run.
     */
    get servicesMissing(): boolean {
        try {
            const services = this.composeDocument.services;

            return services.names.some((name) => {
                if (this._services.has(name)) {
                    return false;
                }

                const service = services.getService(name);

                if (service.has("profiles")) {
                    return false;
                }

                const replicas = service.get("scale") ?? service.get("deploy")?.replicas;
                return replicas !== 0;
            });
        } catch (e) {
            // Unparseable compose file: there is nothing to compare against
            return false;
        }
    }

    /**
     * Forget the remembered remote digests, so the next check asks the
     * registries rather than answering from what it read a moment ago.
     */
    static forgetRemoteImageDigests() {
        Stack.imageRepository.forgetRemoteDigests();
    }

    /**
     * This stack's auto update preference, read from `x-dockge.auto-update` in
     * its compose file. `null` means the stack does not state one, so the global
     * default in Settings applies.
     */
    get autoUpdate(): AutoUpdatePolicy {
        try {
            const value = this.composeDocument.xDockge.autoUpdate;
            return value === undefined ? null : value;
        } catch (e) {
            // Unparseable compose file: treat it as "no preference"
            return null;
        }
    }

    /**
     * Write the auto update preference into the compose file, or remove it
     * (`null`) so the stack follows the global default again.
     * @param policy true, false, or null to inherit
     */
    async setAutoUpdate(policy: AutoUpdatePolicy) : Promise<void> {
        if (!this.isManagedByDockge) {
            throw new ValidationError("Stack is not managed by Dockge");
        }

        const composeFilePath = path.join(this.path, this._composeFileName);

        // Re-read from disk instead of using the cached copy, so an edit made
        // elsewhere since this Stack object was created is not silently reverted.
        const composeYAML = await fsAsync.readFile(composeFilePath, "utf-8");

        this._composeYAML = setAutoUpdateInYAML(composeYAML, policy === null ? undefined : policy);
        this._composeDocument = undefined;
        await fsAsync.writeFile(composeFilePath, this._composeYAML);

        // Other cached copies of this stack still hold the previous compose file
        Stack.invalidateCache(this.name);
    }

    /**
     * Write the compose override file, or take it away when the editor is left
     * empty.
     *
     * Kept out of save(): the override is not parsed for services, is not sent
     * back through saveStack(), and a stack that never had one must not end up
     * with an empty file that docker compose would still merge.
     * @param content The override file's new contents
     * @param expectedRevision The revision the page loaded, if it sent one
     * @returns The new revision, when the save was checked against one
     */
    async saveComposeOverride(content : string, expectedRevision? : string) : Promise<string | undefined> {
        if (!this.isManagedByDockge) {
            throw new ValidationError("Stack is not managed by Dockge");
        }

        // Under the same lock as save(), so the check and the write cannot be
        // split by a save from another browser
        return Stack.withSaveLock(this.name, async () => {
            this.checkRevision(expectedRevision);
            await this.writeComposeOverride(content);

            // What the page should send with the save that follows. Only a
            // page that sent a revision has a use for it.
            if (expectedRevision === undefined) {
                return undefined;
            }
            this.clearFileCache();
            return this.revision;
        });
    }

    /**
     * The body of {@link saveComposeOverride}, which holds the save lock.
     * @param content The override file's new contents
     */
    private async writeComposeOverride(content : string) : Promise<void> {
        const filePath = path.join(this.path, this.composeOverrideFileName);
        const trimmed = content.trim();

        if (!trimmed) {
            await fsAsync.rm(filePath, { force: true });
            this._composeOverrideYAML = "";
            Stack.invalidateCache(this.name);
            return;
        }

        // Refused here rather than by docker later, where it would come back as
        // a failed deploy with the reason buried in the terminal
        yaml.parse(content);

        await fsAsync.writeFile(filePath, content);
        this._composeOverrideYAML = content;
        Stack.invalidateCache(this.name);
    }

    async validate() {
        // Check name, allows [a-z][0-9] _ - only
        if (!STACK_NAME_PATTERN.test(this.name)) {
            throw new ValidationError("Stack name can only contain [a-z][0-9] _ - only");
        }

        // Check YAML format
        yaml.parse(this.composeYAML);

        let lines = this.composeENV.split("\n");

        // Check if the .env is able to pass docker-compose
        // Prevent "setenv: The parameter is incorrect"
        // It only happens when there is one line and it doesn't contain "="
        if (lines.length === 1 && !lines[0].includes("=") && lines[0].length > 0) {
            throw new ValidationError("Invalid .env format");
        }

        // save yaml and env as temporary files
        //
        // The suffix is unique per call: the names used to be fixed, so two
        // saves of the same stack at once wrote over each other's temp files and
        // the first one to finish deleted the other's out from under it.
        const tempSuffix = randomUUID().substring(0, 8);
        const tempYamlName = `${this._composeFileName}.${tempSuffix}.tmp`;
        const tempEnvName = `.env.${tempSuffix}.temp`;

        const tempYamlPath = path.join(this.path, tempYamlName);
        const tempEnvPath = path.join(this.path, tempEnvName);
        const realEnvPath = path.join(this.path, ".env");

        await this.saveFiles(tempYamlPath, tempEnvPath);

        // Also ensure the real .env file exists for validation
        // This is needed because compose.yaml may contain env_file: .env references
        const realEnvExistedBefore = await fileExists(realEnvPath);
        if (!realEnvExistedBefore) {
            await fsAsync.writeFile(realEnvPath, this.composeENV);
        }

        const hasEnvFile = this.composeENV.trim() !== "";
        let validated = false;

        try {
            // check the files with docker compose

            const args = [ "compose", "-f", tempYamlName ];
            if (hasEnvFile) {
                args.push("--env-file", tempEnvName);
            }
            args.push("config", "--dry-run");

            await childProcessAsync.spawn("docker", args, {
                cwd: this.path,
                encoding: "utf-8",
            });
            validated = true;
        } catch (e) {
            log.warn("validate", e);

            // Extract error information from the spawn error
            const spawnError = e as { stderr?: string; stdout?: string; code?: number; message?: string };
            let valMsg = spawnError.stderr?.trim() || spawnError.stdout?.trim();

            if (valMsg) {
                // remove prefix
                valMsg = valMsg.replace(/^validating .*?: /, "");
            } else {
                // If no stderr/stdout, provide a meaningful default message
                // This handles cases where the process fails without output (e.g., ENOENT)
                if (spawnError.code !== undefined && spawnError.code !== null) {
                    valMsg = `Docker compose validation failed with exit code ${spawnError.code}`;
                } else if (spawnError.message) {
                    valMsg = spawnError.message;
                } else {
                    valMsg = "Docker compose validation failed. Please check that docker is installed and accessible.";
                }
            }

            throw new ValidationError(valMsg);
        } finally {
            // Both are written unconditionally by saveFiles() above, so both
            // are removed unconditionally. Removing the env one only when
            // hasEnvFile left a file behind on every save of a stack whose
            // .env is empty, which the unique name turned into a new one each
            // time instead of a single reused temp file.
            await fsAsync.unlink(tempYamlPath).catch(() => {});
            await fsAsync.unlink(tempEnvPath).catch(() => {});

            // The real .env is left alone on success: saveFiles() is about to
            // overwrite it with the final version.
            //
            // On failure it is only removed when this call is what created it.
            // A new stack has its whole directory deleted by save() anyway, but
            // an update of a stack that had no .env used to leave this one
            // behind - a file the user never asked for, written from a compose
            // file that did not validate.
            if (!validated && !realEnvExistedBefore) {
                await fsAsync.unlink(realEnvPath).catch(() => {});
            }
        }
    }

    get composeYAML() : string {
        if (this._composeYAML === undefined) {
            try {
                this._composeYAML = fs.readFileSync(path.join(this.path, this._composeFileName), "utf-8");
            } catch (e) {
                this._composeYAML = "";
            }
        }
        return this._composeYAML;
    }

    get composeOverrideYAML() : string {
        if (this._composeOverrideYAML === undefined) {
            try {
                this._composeOverrideYAML = fs.readFileSync(path.join(this.path, this.composeOverrideFileName), "utf-8");
            } catch (e) {
                // No override file, which is the normal case
                this._composeOverrideYAML = "";
            }
        }
        return this._composeOverrideYAML;
    }

    /**
     * Whichever override file this stack already has, so it is written back
     * under the name it came in with rather than a second one appearing
     * alongside it. Resolved on demand rather than in the constructor: a cached
     * Stack outlives the directory it describes.
     */
    get composeOverrideFileName() : string {
        if (this._composeOverrideFileName === undefined) {
            this._composeOverrideFileName = acceptedComposeOverrideFileNames.find(
                (filename) => fs.existsSync(path.join(this.path, filename))
            ) ?? DEFAULT_COMPOSE_OVERRIDE_FILE_NAME;
        }

        return this._composeOverrideFileName;
    }

    get composeENV() : string {
        if (this._composeENV === undefined) {
            try {
                this._composeENV = fs.readFileSync(path.join(this.path, ".env"), "utf-8");
            } catch (e) {
                this._composeENV = "";
            }
        }
        return this._composeENV;
    }

    get composeDocument(): ComposeDocument {
        if (!this._composeDocument) {
            this._composeDocument = new ComposeDocument(this.composeYAML, this.composeENV);
        }

        return this._composeDocument!;
    }

    /**
     * This stack's directory, with every symlink along the way resolved and
     * containment inside stacksDir already checked.
     *
     * Resolving here rather than in the callers is the point: a lexical
     * path.join() is what every read and write used to be built from, so the
     * containment check at the entry points validated a value nothing went on
     * to use, and an operation could still follow a symlink out of stacksDir.
     *
     * Memoised, and first taken in the constructor, so the resolution happens
     * once at a known moment: a symlink planted later cannot change where the
     * operations already in flight are pointed.
     * @throws {ValidationError} If the name does not resolve inside stacksDir
     */
    get path() : string {
        if (this._resolvedPath === undefined) {
            this._resolvedPath = Stack.resolveStackDir(this.server, this.name);
        }
        return this._resolvedPath;
    }

    get metadataPath() : string {
        return path.join(this.path, "dockge.json");
    }

    get tags() : string[] {
        if (!this._tagsLoaded) {
            this.loadMetadata();
        }
        return this._tags;
    }

    /**
     * Load metadata from dockge.json file
     */
    protected loadMetadata() : void {
        try {
            if (fs.existsSync(this.metadataPath)) {
                const metadata = JSON.parse(fs.readFileSync(this.metadataPath, "utf-8"));
                this._tags = Array.isArray(metadata.tags) ? metadata.tags : [];
            } else {
                this._tags = [];
            }
        } catch (e) {
            log.error("loadMetadata", `Failed to load metadata for stack ${this.name}: ${e}`);
            this._tags = [];
        }
        this._tagsLoaded = true;
    }

    /**
     * Save metadata to dockge.json file
     */
    protected async saveMetadata() : Promise<void> {
        try {
            // Only save if the stack directory exists
            if (!this.isManagedByDockge) {
                return;
            }

            const metadata = {
                tags: this._tags
            };
            await fsAsync.writeFile(this.metadataPath, JSON.stringify(metadata, null, 2));
        } catch (e) {
            log.error("saveMetadata", `Failed to save metadata for stack ${this.name}: ${e}`);
            throw e;
        }
    }

    /**
     * Update tags for this stack
     */
    async updateTags(tags: string[]) : Promise<void> {
        // Trimmed, blanks dropped, each capped, checked before anything loads
        const cleaned = cleanTags(tags);

        // Load existing metadata first so we don't clobber other fields
        if (!this._tagsLoaded) {
            this.loadMetadata();
        }

        this._tags = cleaned;

        this._tagsLoaded = true;
        await this.saveMetadata();
    }

    /**
 * Save the stack to the disk
 * @param isAdd
 */
    async save(isAdd : boolean, expectedRevision? : string) {
        // Taking the path is what rejects a name that would escape the stacks
        // directory, and it is the same value every write below lands on
        // (validate() also enforces the name charset).
        this.path;

        // One save of a given stack at a time. Unique temp file names stop two
        // saves clobbering each other's scratch files, but .env and the compose
        // file are shared no matter what they are called: overlapping saves had
        // one deleting the .env the other was validating against.
        return Stack.withSaveLock(this.name, () => {
            // A new stack has nothing to be stale against
            if (!isAdd) {
                this.checkRevision(expectedRevision);
            }
            return this.saveUnlocked(isAdd);
        });
    }

    /**
     * The body of {@link save}, which holds the stack's save lock around it.
     * @param isAdd Whether the stack is being created
     */
    private async saveUnlocked(isAdd : boolean) {

        let dir = this.path;

        // Check if the name is used if isAdd
        if (isAdd) {
            if (await fileExists(dir)) {
                throw new ValidationError("Stack name already exists");
            }

            // Create temporary directory for validation
            await fsAsync.mkdir(dir);

            try {
            // Validate the compose file
                await this.validate();

                // Everything is good, writing the main files
                await this.saveFiles(path.join(dir, this._composeFileName), path.join(dir, ".env"));
            } catch (error) {
            // If validation fails, clean up the directory we just created
                await fsAsync.rm(dir, { recursive: true,
                    force: true });
                throw error;
            }
        } else {
            if (!await fileExists(dir)) {
                throw new ValidationError("Stack not found");
            }

            // For updates, validate before writing
            await this.validate();

            // Everything is good, writing the main files
            await this.saveFiles(path.join(dir, this._composeFileName), path.join(dir, ".env"));
        }
    }

    private async saveFiles(yamlPath: string, envPath: string) {
        // Write or overwrite the compose.yaml
        await fsAsync.writeFile(yamlPath, this.composeYAML);

        // Always write the .env file, even if empty
        // This ensures that any env_file references in compose.yaml will work
        await fsAsync.writeFile(envPath, this.composeENV);
    }

    async deploy(socket : DockgeSocket | undefined) : Promise<number> {
        if (await this.handOffIfSelf(socket, [ "compose", "up", "-d", "--remove-orphans" ])) {
            return 0;
        }

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "up", "-d", "--remove-orphans" ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to deploy, please check the terminal output for more information.");
        }

        return exitCode;
    }

    /**
     * Take the stack down and remove its folder: into the trash, or for good
     * when the trash is turned off.
     * @param socket The socket to show the output to
     * @returns The trash entry's id, or "" when the folder was removed for good
     */
    async delete(socket: DockgeSocket | undefined) : Promise<string> {
        await this.refuseIfSelf("delete", "down");

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "down", "--remove-orphans" ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to delete, please check the terminal output for more information.");
        }

        // Keep the folder in the trash, with any data beside the compose
        // file, unless the trash is turned off
        const retentionDays = await Trash.retentionDays();
        if (retentionDays > 0) {
            const id = await new Trash(this.server.stacksDir).add(this.path, this.name);
            log.info("trash", `Stack ${this.name} moved to the trash as ${id}`);
            return id;
        }

        await fsAsync.rm(this.path, {
            recursive: true,
            force: true
        });

        return "";
    }

    /**
     * The image one service runs, and the version its labels give. Read from
     * the container, so it is the image actually running, not the one the
     * compose file asks for.
     * @param service The service's name
     */
    async imageVersion(service: string): Promise<ImageVersion> {
        if (typeof service !== "string" || service === "" || service.startsWith("-")) {
            throw new ValidationError("Invalid service name");
        }

        const ps = this.isManagedByDockge
            ? await childProcessAsync.spawn("docker", [ "compose", "ps", "--all", "--format", "json", service ], {
                cwd: this.path,
                encoding: "utf-8",
            })
            : await childProcessAsync.spawn("docker", [ "compose", "-p", this.name, "ps", "--all", "--format", "json", service ], {
                encoding: "utf-8",
            });

        // One JSON object a line, or one array, depending on the compose version
        const text = ps.stdout?.toString().trim() ?? "";
        const entries = text.startsWith("[") ? JSON.parse(text) : text.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
        const container = entries.find((e: { Service?: string }) => e.Service === service);

        if (!container?.ID) {
            throw new ValidationError("This service has no container yet. Start it to see its image version.");
        }

        const imageId = (await childProcessAsync.spawn("docker", [ "inspect", "--format", "{{.Image}}", container.ID ], {
            encoding: "utf-8",
        })).stdout?.toString().trim() ?? "";

        const inspect = JSON.parse((await childProcessAsync.spawn("docker", [ "image", "inspect", "--format", "json", imageId ], {
            encoding: "utf-8",
        })).stdout?.toString() || "[]");

        if (!Array.isArray(inspect) || !inspect[0]) {
            throw new Error("Docker did not describe the image " + imageId);
        }

        return imageVersionFromInspect(container.Image ?? "", inspect[0]);
    }

    /**
     * The registry tags that point at the very image one service runs, e.g.
     * "1.27.3" for a service on "nginx:latest".
     * @param service The service's name
     */
    async findImageTags(service: string): Promise<ImageVersion & ImageTagMatch> {
        const version = await this.imageVersion(service);
        const match = await findMatchingTags(version.image, version.digests, Stack.imageRepository);
        return { ...version,
            ...match };
    }

    async getServiceStats(): Promise<Map<string, StatsData>> {
        const serviceStats = new Map<string, StatsData>();
        try {
            const statsRes = await childProcessAsync.spawn("docker", [ "compose", "stats", "--no-stream", "--format", "json" ], {
                cwd: this.path,
                encoding: "utf-8",
            });

            if (statsRes.stdout) {
                const statsLines = statsRes.stdout?.toString().split("\n");

                for (let statsLine of statsLines) {
                    if (statsLine != "") {
                        const stats = JSON.parse(statsLine);
                        serviceStats.set(
                            stats.Name,
                            {
                                cpuPerc: stats.CPUPerc,
                                memUsage: stats.MemUsage,
                                memPerc: stats.MemPerc,
                                netIO: stats.NetIO,
                                blockIO: stats.BlockIO
                            }
                        );
                    }
                }
            }
        } catch (e) {
            log.error("getServiceStats", e);
        }

        return serviceStats;
    }

    /**
     * Whether a service's container exited because it was done, rather than
     * because it failed or was stopped: it exited with code 0, and it is not
     * a service that is meant to keep running (restart: always or
     * unless-stopped), which would only exit cleanly when stopped by hand.
     * @param serviceName The service
     * @param status Its status as docker compose ps gives it, e.g. "Exited (0) 2 minutes ago"
     */
    protected exitedOnPurpose(serviceName : string, status : string | undefined) : boolean {
        if (!status || !/^Exited \(0\)/.test(status)) {
            return false;
        }

        const service = this.composeDocument.services.getService(serviceName);
        if (!service.exists) {
            return false;
        }

        const restart = String(service.get("restart", "", true) ?? "");
        const condition = String(service.get("deploy", {}, true)?.restart_policy?.condition ?? "");
        return restart !== "always" && restart !== "unless-stopped" && condition !== "any";
    }

    async updateData() {
        const services = new Map<string, ServiceData>();
        const composeDocument = this.composeDocument;

        // Store previous state for change detection
        const oldStatus = this._status;
        const oldUnhealthy = this._unhealthy;
        const oldServices = new Map(this._services);

        try {
            // A stack Dockge does not manage has no directory under the stacks
            // directory to run in, which made every refresh fail with ENOENT:
            // compose can list its containers by project name alone
            const res = this.isManagedByDockge
                ? await childProcessAsync.spawn("docker", [ "compose", "ps", "--all", "--format", "json" ], {
                    cwd: this.path,
                    encoding: "utf-8",
                })
                : await childProcessAsync.spawn("docker", [ "compose", "-p", this.name, "ps", "--all", "--format", "json" ], {
                    encoding: "utf-8",
                });

            // No output means the stack has no containers at all, which is a
            // result like any other: returning here instead would leave the
            // status, services and check flags describing containers that are
            // no longer there.
            const lines = res.stdout ? res.stdout.toString().split("\n") : [];

            let runningCount = 0;
            let ignoredRunningCount = 0;
            let exitedCount = 0;
            let ignoredExitedCount = 0;
            let createdCount = 0;
            let completedCount = 0;
            this._unhealthy = false;
            this._recreateNecessary = false;
            this._imageUpdatesAvailable = false;

            // Set to false by any service whose images could not be compared
            // against the registry, so that "nothing is flagged" is not mistaken
            // for "everything is up to date"
            let imageCheckConclusive = true;

            // Set by any service that asked not to be checked at all. Kept
            // apart from the above: one is a lookup that failed, the other is
            // an instruction we are following.
            let imageChecksOptedOut = false;

            for (let line of lines) {
                if (line != "") {
                    const serviceInfo = JSON.parse(line);

                    const composeService = composeDocument.services.getService(serviceInfo.Service);
                    const composeServiceLabels = composeService.labels;

                    // A service docker knows about that this compose file does
                    // not declare, which is what `include:` produces: the file
                    // says nothing about the image it should be running, so
                    // there is nothing to compare the running one against.
                    // Without this the service would claim a recreate was due
                    // on every single refresh.
                    const recreateNecessary = composeService.exists && serviceInfo.Image !== composeService.image;
                    if (recreateNecessary) {
                        this._recreateNecessary = true;
                    }

                    let imageInfo = Stack.imageRepository.getImageInfo(this.name, serviceInfo.Service, serviceInfo.Image);

                    let serviceImageUpdateAvailable = false;
                    if (!recreateNecessary && !composeServiceLabels.isFalse(LABEL_IMAGEUPDATES_CHECK)) {
                        const localImageId = serviceInfo.Labels?.match(/com\.docker\.compose\.image=([^,]+)/)?.[1] ?? "";

                        if (localImageId !== imageInfo.localId) {
                            try {
                                imageInfo = await Stack.imageRepository.updateLocal(this.name, serviceInfo.Service, serviceInfo.Image);
                            } catch (e) {
                                log.error("updateStackData", "Stack: '" + this.name + "' service: '" + serviceInfo.Service + "': " + e);
                            }
                        }

                        if (
                            imageInfo.isImageUpdateAvailable()
                            && imageInfo.remoteDigest !== composeServiceLabels.get(LABEL_IMAGEUPDATES_IGNORE)
                        ) {
                            serviceImageUpdateAvailable = true;
                            this._imageUpdatesAvailable = true;
                        }

                        // No remote digest means the registry was never reached:
                        // skopeo is missing, it is rate limiting us, the login
                        // was refused. A pinned image is the one case where
                        // there is nothing to reach for.
                        if (!imageInfo.remoteDigest && !ImageRepository.isDigestPinned(serviceInfo.Image)) {
                            imageCheckConclusive = false;
                        }
                    } else if (!recreateNecessary) {
                        // Checks turned off for this service. Nothing is known
                        // about whether it is behind, and nothing is meant to
                        // be: leave it out of the stack's verdict rather than
                        // letting it make the whole stack inconclusive, which
                        // would pull every service on every run.
                        imageChecksOptedOut = true;
                    }

                    services.set(
                        serviceInfo.Service,
                        {
                            name: serviceInfo.Service,
                            containerName: serviceInfo.Name,
                            image: serviceInfo.Image,
                            state: serviceInfo.State,
                            status: serviceInfo.Status,
                            health: serviceInfo.Health,
                            recreateNecessary: recreateNecessary,
                            imageUpdateAvailable: serviceImageUpdateAvailable,
                            remoteImageDigest: imageInfo.remoteDigest
                        }
                    );

                    const ignoreState = composeServiceLabels.isTrue(LABEL_STATUS_IGNORE);
                    const state = serviceInfo.State;
                    if (state === "running" || state === "paused") {
                        if (!ignoreState) {
                            runningCount++;
                        } else {
                            ignoredRunningCount++;
                        }
                    } else if (state === "exited" && this.exitedOnPurpose(serviceInfo.Service, serviceInfo.Status)) {
                        // An init or one-shot container that did its job: the
                        // stack is not half down because of it
                        completedCount++;
                    } else if (state === "exited" || state === "restarting" || state === "dead") {
                        // A container stuck restarting is as down as an exited
                        // one, and reading it as "unknown" would also make an
                        // update skip bringing the stack back up
                        if (!ignoreState) {
                            exitedCount++;
                        } else {
                            ignoredExitedCount++;
                        }
                    } else if (state === "created") {
                        createdCount++;
                    } else if (state !== "removing") {
                        log.warn("updateStackData", "Unexpected service state '" + state + "'");
                    }

                    if (serviceInfo.Health === "unhealthy") {
                        this._unhealthy = true;
                    }
                }
            }

            if (runningCount > 0 && exitedCount > 0) {
                this._status = RUNNING_AND_EXITED;
            } else if (runningCount > 0) {
                this._status = RUNNING;
            } else if (exitedCount > 0) {
                this._status = EXITED;
            } else if (ignoredRunningCount > 0) {
                this._status = RUNNING;
            } else if (ignoredExitedCount > 0) {
                this._status = EXITED;
            } else if (createdCount > 0) {
                this._status = CREATED_STACK;
            } else if (completedCount > 0) {
                // Nothing but one-shot containers, all finished
                this._status = EXITED;
            } else {
                this._status = UNKNOWN;
            }

            if (this._unhealthy) {
                this._status = UNHEALTHY;
            }

            this._services = services;
            this._imageCheckConclusive = imageCheckConclusive;
            this._imageChecksOptedOut = imageChecksOptedOut;

            // Detect and notify status changes (skip on first update to avoid spam)
            if (!this._firstUpdate) {
                await this.detectAndNotifyChanges(oldStatus, oldUnhealthy, oldServices);
            }

            this._firstUpdate = false;
        } catch (e) {
            log.error("updateStackData", e);
        }
    }

    /**
     * Detect status changes and send notifications
     */
    private async detectAndNotifyChanges(
        oldStatus: number,
        oldUnhealthy: boolean,
        oldServices: Map<string, ServiceData>
    ): Promise<void> {
        try {
            // Stack-level status changes
            if (oldStatus !== this._status) {
                if (oldStatus === RUNNING && this._status === EXITED) {
                    await Stack.notificationManager.notifyStackChange(
                        this.name,
                        NotificationEvent.StackExited,
                        "Stack has stopped running"
                    );
                } else if ((oldStatus === EXITED || oldStatus === UNKNOWN || oldStatus === CREATED_STACK) && this._status === RUNNING) {
                    await Stack.notificationManager.notifyStackChange(
                        this.name,
                        NotificationEvent.StackRunning,
                        "Stack is now running"
                    );
                }
            }

            // Check for health status changes
            if (!oldUnhealthy && this._unhealthy) {
                await Stack.notificationManager.notifyStackChange(
                    this.name,
                    NotificationEvent.ServiceUnhealthy,
                    "One or more services are unhealthy"
                );
            } else if (oldUnhealthy && !this._unhealthy) {
                await Stack.notificationManager.notifyStackChange(
                    this.name,
                    NotificationEvent.ServiceHealthy,
                    "All services are healthy"
                );
            }

            // Service-level changes
            for (const [ serviceName, newServiceData ] of this._services.entries()) {
                const oldServiceData = oldServices.get(serviceName);

                if (!oldServiceData) {
                    // New service detected
                    if (newServiceData.state === "running") {
                        await Stack.notificationManager.notifyServiceChange(
                            this.name,
                            serviceName,
                            NotificationEvent.ServiceUp,
                            "Service started"
                        );
                    }
                    continue;
                }

                // Check for state changes
                if (oldServiceData.state !== newServiceData.state) {
                    if (oldServiceData.state === "running" && newServiceData.state === "exited") {
                        // A one-shot container finishing, or a service that
                        // asked for its state to be ignored, is not news
                        if (this.exitedOnPurpose(serviceName, newServiceData.status)
                            || this.composeDocument.services.getService(serviceName).labels.isTrue(LABEL_STATUS_IGNORE)) {
                            continue;
                        }
                        await Stack.notificationManager.notifyServiceChange(
                            this.name,
                            serviceName,
                            NotificationEvent.ServiceDown,
                            `Service exited with status: ${newServiceData.status}`
                        );
                    } else if (oldServiceData.state === "exited" && newServiceData.state === "running") {
                        await Stack.notificationManager.notifyServiceChange(
                            this.name,
                            serviceName,
                            NotificationEvent.ServiceUp,
                            "Service is now running"
                        );
                    }
                }

                // Check for health changes
                if (oldServiceData.health !== newServiceData.health) {
                    if (newServiceData.health === "unhealthy") {
                        await Stack.notificationManager.notifyServiceChange(
                            this.name,
                            serviceName,
                            NotificationEvent.ServiceUnhealthy,
                            `Service health check failed: ${newServiceData.status}`
                        );
                    } else if (oldServiceData.health === "unhealthy" && newServiceData.health !== "unhealthy") {
                        await Stack.notificationManager.notifyServiceChange(
                            this.name,
                            serviceName,
                            NotificationEvent.ServiceHealthy,
                            "Service is now healthy"
                        );
                    }
                }
            }

            // Check for removed services
            for (const [ serviceName, oldServiceData ] of oldServices.entries()) {
                if (!this._services.has(serviceName) && oldServiceData.state === "running") {
                    await Stack.notificationManager.notifyServiceChange(
                        this.name,
                        serviceName,
                        NotificationEvent.ServiceDown,
                        "Service removed or stopped"
                    );
                }
            }
        } catch (e) {
            log.error("detectAndNotifyChanges", `Error sending notifications for stack ${this.name}: ${e}`);
        }
    }

    async updateImageInfos() {
        Stack.imageRepository.resetStack(this.name);
        for (const serviceData of this._services.values()) {
            try {
                await Stack.imageRepository.update(this.name, serviceData.name, serviceData.image);
            } catch (e) {
                log.error("updateImageInfos", "Stack '" + this.name + "' - Image '" + serviceData.image + "': " + e);
            }
        }
    }

    /**
     * Re-read the running services and their images, then recompute the
     * "update available" flags from scratch.
     *
     * Called right after a stack has been updated - the remote digests are only
     * refreshed every few hours, so without this a stack that was just updated
     * keeps its update indicator until the next scheduled check, which reads as
     * "the update did not happen" - and before an auto update run decides
     * whether the stack needs pulling at all.
     */
    async refreshImageUpdateStatus() {
        try {
            // The service list is where the images to look up come from, and it
            // is read lazily: on a freshly started instance nothing has filled
            // it in yet, and a check run against an empty one quietly looks up
            // nothing at all. So read it, look the images up, then read it once
            // more to recompute the flags from what came back.
            await this.updateData();
            await this.updateImageInfos();
            await this.updateData();
        } catch (e) {
            log.error("refreshImageUpdateStatus", "Stack '" + this.name + "': " + e);
        }
    }

    /**
     * Checks if a compose file exists in the specified directory.
     * @async
     * @static
     * @param {string} stacksDir - The directory of the stack.
     * @param {string} filename - The name of the directory to check for the compose file.
     * @returns {Promise<boolean>} A promise that resolves to a boolean indicating whether any compose file exists.
     */
    static async composeFileExists(stacksDir : string, filename : string) : Promise<boolean> {
        let filenamePath = path.join(stacksDir, filename);
        // Check if any compose file exists
        for (const filename of acceptedComposeFileNames) {
            let composeFile = path.join(filenamePath, filename);
            if (await fileExists(composeFile)) {
                return true;
            }
        }
        return false;
    }

    static async getStackList(server : DockgeServer, useCacheForManaged = false) : Promise<Map<string, Stack>> {
        let stacksDir = server.stacksDir;
        let stackList : Map<string, Stack>;

        // Use cached stack list?
        if (useCacheForManaged && this.managedStackList.size > 0) {
            // A copy, not the cache itself. Stacks docker knows about but Dockge
            // does not are added to this list further down, and writing those
            // into the cache left them there for good: they kept being sent to
            // every browser, with the status they last had, long after the
            // compose project behind them was gone.
            stackList = new Map(this.managedStackList);
        } else {
            stackList = new Map<string, Stack>();

            // Scan the stacks directory, and get the stack list
            let filenameList = await fsAsync.readdir(stacksDir);

            for (let filename of filenameList) {
                try {
                    // Check if it is a directory
                    let stat = await fsAsync.stat(path.join(stacksDir, filename));
                    if (!stat.isDirectory()) {
                        continue;
                    }
                    // If no compose file exists, skip it
                    if (!await Stack.composeFileExists(stacksDir, filename)) {
                        continue;
                    }
                    filename = await Stack.normalizeStackDir(stacksDir, filename);
                    let stack = await this.getStack(server, filename, false);
                    stack._status = CREATED_FILE;
                    stackList.set(filename, stack);
                } catch (e) {
                    if (e instanceof Error) {
                        log.warn("getStackList", `Failed to get stack ${filename}, error: ${e.message}`);
                    }
                }
            }

            // Cache by copying
            this.managedStackList = new Map(stackList);
        }

        // Get status from docker compose ls
        let res = await childProcessAsync.spawn("docker", [ "compose", "ls", "--all", "--format", "json" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return stackList;
        }

        let composeList = JSON.parse(res.stdout.toString());

        for (let composeStack of composeList) {
            // These names come from docker, not from Dockge, so one that cannot
            // be turned into a usable directory is skipped rather than allowed
            // to take the whole stack list down with it
            try {
                let stack = stackList.get(composeStack.Name);

                // This stack probably is not managed by Dockge, but we still want to show it
                if (!stack) {
                    // Skip the dockge stack if it is not managed by Dockge
                    if (composeStack.Name === "dockge") {
                        continue;
                    }
                    stack = new Stack(server, composeStack.Name);
                    stackList.set(composeStack.Name, stack);
                }

                stack._configFilePath = composeStack.ConfigFiles;

                if (composeStack.Status.startsWith("running")) {
                    // Only running containers, nothing more to check
                    stack._status = stack._unhealthy ? UNHEALTHY : RUNNING;
                } else {
                    // We have to check the stack data, to get the correct status
                    await stack.updateData();
                }
            } catch (e) {
                log.warn("getStackList", `Skipping compose project "${composeStack?.Name}": ${e}`);
            }
        }

        return stackList;
    }

    /**
     * Rename a stack directory whose name is not a valid stack name, e.g. one
     * created by hand as "Abc", to the name docker compose already knows it by.
     *
     * Left as it is, such a stack shows up but cannot be saved, since saving
     * checks the name, and the name cannot be changed from Dockge either.
     *
     * Nothing is renamed when no valid name is left, or when a different
     * directory already has it: that is for the user to sort out, and the
     * stack stays listed under its current name meanwhile.
     * @param stacksDir The stacks directory
     * @param dirName The name of a directory inside it
     * @returns The name the directory has now
     */
    static async normalizeStackDir(stacksDir : string, dirName : string) : Promise<string> {
        if (STACK_NAME_PATTERN.test(dirName)) {
            return dirName;
        }

        const newName = normalizeStackName(dirName);
        if (!newName) {
            log.warn("getStackList", `Stack directory "${dirName}" has no usable stack name, please rename it`);
            return dirName;
        }

        const oldPath = path.join(stacksDir, dirName);
        const newPath = path.join(stacksDir, newName);

        try {
            let target : fs.Stats | undefined;
            try {
                target = await fsAsync.lstat(newPath);
            } catch (e) {
                // Nothing there, which is what is wanted
            }

            if (target) {
                const source = await fsAsync.lstat(oldPath);

                // On a case-insensitive filesystem "abc" is "Abc" itself. Going
                // through a temporary name is what makes the new case stick.
                if (source.ino === target.ino && source.dev === target.dev) {
                    const tempPath = path.join(stacksDir, `.${newName}.${randomUUID().substring(0, 8)}.rename`);
                    await fsAsync.rename(oldPath, tempPath);
                    try {
                        await fsAsync.rename(tempPath, newPath);
                    } catch (e) {
                        // Put it back rather than leave it under a hidden name
                        await fsAsync.rename(tempPath, oldPath);
                        throw e;
                    }
                } else {
                    log.warn("getStackList", `Cannot rename stack directory "${dirName}" to "${newName}", which already exists`);
                    return dirName;
                }
            } else {
                await fsAsync.rename(oldPath, newPath);
            }
        } catch (e) {
            log.warn("getStackList", `Failed to rename stack directory "${dirName}" to "${newName}": ${e}`);
            return dirName;
        }

        log.info("getStackList", `Renamed stack directory "${dirName}" to "${newName}"`);
        Stack.invalidateCache(dirName);
        return newName;
    }

    /**
     * Ensure a stack name resolves to a directory strictly inside stacksDir.
     * Prevents path traversal (e.g. "../../etc") from lifecycle operations that
     * build filesystem paths from the socket-supplied name.
     * @param server
     * @param stackName
     * @returns The resolved, validated absolute stack directory
     */
    static resolveStackDir(server: DockgeServer, stackName: string) : string {
        // One directory name, nothing else. "./dockge", "dockge/." or
        // "web/data" stay inside stacksDir, so the checks below let them
        // through, but each names a stack under a second spelling: one that
        // the self-stack guard, the locks and the cache, all keyed by name, do
        // not recognise, and that delete would remove a subfolder through.
        if (typeof stackName !== "string" || stackName === "" || stackName === "." || stackName === ".."
            || stackName.includes("/") || stackName.includes("\\") || stackName.includes("\0")) {
            throw new ValidationError("Invalid stack name");
        }

        // realpath, not just path.resolve: resolving lexically only rules out
        // "..", and says nothing about a symlink. An entry inside stacksDir
        // pointing somewhere else would pass a lexical check and then be written
        // through. The stacks directory itself is resolved the same way, so a
        // symlinked stacksDir still matches its own contents.
        const stacksDirResolved = Stack.realPath(path.resolve(server.stacksDir));
        const dirResolved = Stack.realPath(path.resolve(path.join(server.stacksDir, stackName)));

        // Must be a strict subdirectory of stacksDir
        if (dirResolved !== stacksDirResolved && !dirResolved.startsWith(stacksDirResolved + path.sep)) {
            throw new ValidationError("Invalid stack name");
        }

        // Disallow the stacksDir itself (empty / dot names)
        if (dirResolved === stacksDirResolved) {
            throw new ValidationError("Invalid stack name");
        }

        return dirResolved;
    }

    /**
     * A path with every symlink along it resolved.
     *
     * A stack that does not exist yet has nothing to resolve, and neither does
     * one whose parent is missing, so the deepest part that does exist is
     * resolved and the rest is appended. That is what makes the check work for
     * a stack being created: the directory is not there, but the symlink that
     * would take it out of stacksDir would be.
     * @param target The path to resolve
     */
    private static realPath(target : string) : string {
        let head = target;
        const tail : string[] = [];

        for (;;) {
            try {
                return path.join(fs.realpathSync(head), ...tail);
            } catch (e) {
                // Only "it is not there yet" means keep walking up. Anything
                // else - a permission error, a symlink loop - is a path we
                // cannot vouch for, and falling back to a lexical resolve would
                // reinstate exactly the check this replaced.
                const code = (e as NodeJS.ErrnoException).code;
                if (code !== "ENOENT" && code !== "ENOTDIR") {
                    throw new ValidationError(`Cannot resolve the stack path: ${code ?? e}`);
                }

                const parent = path.dirname(head);

                // Reached the root without finding anything that exists
                if (parent === head) {
                    return target;
                }

                tail.unshift(path.basename(head));
                head = parent;
            }
        }
    }

    static async getStack(server: DockgeServer, stackName: string, useCache = true) : Promise<Stack> {
        // Reject any name that would escape the stacks directory before touching the filesystem
        Stack.resolveStackDir(server, stackName);

        let dir = path.join(server.stacksDir, stackName);

        if (useCache) {
            const cachedStack = this.managedStackList.get(stackName);
            if (cachedStack) {
                // The status and service data are what the cache is for, and
                // they are refreshed on their own schedule. The compose files
                // are not: they are read once and memoised, so a stack edited
                // outside Dockge kept serving the old text - and saving from
                // that screen wrote it straight back over the edit.
                cachedStack.clearFileCache();
                return cachedStack;
            }
        }

        if (!await fileExists(dir) || !(await fsAsync.stat(dir)).isDirectory()) {
            // Maybe it is a stack managed by docker compose directly
            let stackList = await this.getStackList(server, true);
            let stack = stackList.get(stackName);

            if (stack) {
                return stack;
            } else {
                // Really not found
                throw new ValidationError("Stack not found");
            }
        }

        let stack : Stack;

        stack = new Stack(server, stackName);
        stack._configFilePath = path.resolve(dir);

        await stack.updateData();

        return stack;
    }

    async start(socket: DockgeSocket | undefined) {
        if (await this.handOffIfSelf(socket, [ "compose", "up", "-d", "--remove-orphans" ])) {
            return 0;
        }

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "up", "-d", "--remove-orphans" ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to start, please check the terminal output for more information.");
        }

        return exitCode;
    }

    async stop(socket: DockgeSocket | undefined) : Promise<number> {
        await this.refuseIfSelf("stop", "stop");

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "stop" ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to stop, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async restart(socket: DockgeSocket | undefined) : Promise<number> {
        if (await this.handOffIfSelf(socket, [ "compose", "restart" ])) {
            return 0;
        }

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "restart" ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to restart, please check the terminal output for more information.");
        }

        return exitCode;
    }

    async stopService(socket: DockgeSocket | undefined, service: string): Promise<number> {
        await this.refuseIfSelf("stop", "stop", service);

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "stop", service ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to stop service, please check the terminal output for more information.");
        }
        return exitCode;
    }

    async startService(socket: DockgeSocket | undefined, service: string): Promise<number> {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "start", service ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to start service, please check the terminal output for more information.");
        }

        // Update image infos
        await this.updateImageInfos();

        return exitCode;
    }

    async restartService(socket: DockgeSocket | undefined, service: string): Promise<number> {
        if (await this.handOffIfSelf(socket, [ "compose", "restart", service ], service)) {
            return 0;
        }

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "restart", service ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to restart service, please check the terminal output for more information.");
        }

        return exitCode;
    }

    async recreateService(socket: DockgeSocket | undefined, service: string): Promise<number> {
        if (await this.handOffIfSelf(socket, [ "compose", "up", "-d", "--force-recreate", service ], service)) {
            return 0;
        }

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "up", "-d", "--force-recreate", service ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to recreate service, please check the terminal output for more information.");
        }

        return exitCode;
    }

    async down(socket: DockgeSocket | undefined) : Promise<number> {
        await this.refuseIfSelf("take down", "down");

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "down" ], this.path);
        if (exitCode !== 0) {
            throw new Error("Failed to down, please check the terminal output for more information.");
        }
        return exitCode;
    }

    /**
     * Pull the stack's images, and recreate it on them if it is running.
     * @param socket Client that asked for it, if any
     * @param pruneAfterUpdate Prune unused images afterwards
     * @param pruneAllAfterUpdate Prune all unused images, not only dangling ones
     * @param trigger What started it, for the update history
     */
    async update(socket: DockgeSocket | undefined, pruneAfterUpdate: boolean, pruneAllAfterUpdate: boolean, trigger : UpdateTrigger = "manual") {
        // socket is optional so scheduled auto-updates can run without a client attached.
        // A missing socket means the local (master) endpoint, whose name is the empty string.
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const run = new UpdateRun(this.name, null, trigger);
        const status = (key : string, text : string) => {
            Terminal.writeStatus(socket, terminalName, key, text);
            run.recorder.note(text);
        };

        try {
            let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "pull" ], this.path, run.recorder);
            if (exitCode !== 0) {
                throw new Error("Failed to pull, please check the terminal output for more information.");
            }

            // If the stack is running, restart it
            await this.updateData();
            if (this.isStarted) {
                if (await SelfStack.isSelfStack(this.name)) {
                    await this.handOffUpdate(socket, terminalName, run, [ "compose", "up", "-d", "--remove-orphans" ], pruneAfterUpdate, pruneAllAfterUpdate);
                    return 0;
                }

                status("statusStackRedeploying", "Images pulled, redeploying the stack...");

                await sleep(500); // sleep to wait for terminal output finished

                exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "up", "-d", "--remove-orphans" ], this.path, run.recorder);
                if (exitCode !== 0) {
                    throw new Error("Failed to restart, please check the terminal output for more information.");
                }
            } else {
                status("statusStackNotRunning", "Images pulled. The stack is not running, so nothing was redeployed.");
            }

            exitCode = await this.pruneAfterUpdate(socket, terminalName, run, pruneAfterUpdate, pruneAllAfterUpdate, exitCode);

            // The stack now runs whatever the registry had, so clear the update
            // indicator instead of leaving it up until the next scheduled check
            status("statusCheckingImageUpdates", "Checking image update status...");
            await this.refreshImageUpdateStatus();
            status("statusUpdateFinished", "Update finished.");

            await run.finish();
            return exitCode;
        } catch (e) {
            await run.finish(e);
            throw e;
        }
    }

    /**
     * Pull one service's image and recreate it on it.
     * @param socket Client that asked for it, if any
     * @param service The service
     * @param pruneAfterUpdate Prune unused images afterwards
     * @param pruneAllAfterUpdate Prune all unused images, not only dangling ones
     * @param trigger What started it, for the update history
     */
    async updateService(socket: DockgeSocket | undefined, service: string, pruneAfterUpdate: boolean, pruneAllAfterUpdate: boolean, trigger : UpdateTrigger = "manual") {
        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        const run = new UpdateRun(this.name, service, trigger);
        const status = (key : string, text : string) => {
            Terminal.writeStatus(socket, terminalName, key, text);
            run.recorder.note(text);
        };

        try {
            let exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "pull", service ], this.path, run.recorder);
            if (exitCode !== 0) {
                throw new Error("Failed to pull, please check the terminal output for more information.");
            }

            if (await SelfStack.isSelfService(this.name, service)) {
                await this.handOffUpdate(socket, terminalName, run, [ "compose", "up", "-d", "--remove-orphans", service ], pruneAfterUpdate, pruneAllAfterUpdate);
                return 0;
            }

            status("statusServiceRedeploying", "Image pulled, redeploying the service...");

            await sleep(500); // sleep to wait for terminal output finished

            exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", [ "compose", "up", "-d", "--remove-orphans", service ], this.path, run.recorder);
            if (exitCode !== 0) {
                throw new Error("Failed to restart, please check the terminal output for more information.");
            }

            exitCode = await this.pruneAfterUpdate(socket, terminalName, run, pruneAfterUpdate, pruneAllAfterUpdate, exitCode);

            // See update(): the service is on the current image now
            status("statusCheckingImageUpdates", "Checking image update status...");
            await this.refreshImageUpdateStatus();
            status("statusUpdateFinished", "Update finished.");

            await run.finish();
            return exitCode;
        } catch (e) {
            await run.finish(e);
            throw e;
        }
    }

    /**
     * The prune step of an update, when it was asked for.
     * @param socket Client that asked for the update, if any
     * @param terminalName Terminal the update runs under
     * @param run The update
     * @param pruneAfterUpdate Whether to prune at all
     * @param pruneAllAfterUpdate Prune all unused images, not only dangling ones
     * @param exitCode The exit code so far, returned when nothing is pruned
     * @returns The exit code
     */
    protected async pruneAfterUpdate(socket : DockgeSocket | undefined, terminalName : string, run : UpdateRun, pruneAfterUpdate : boolean, pruneAllAfterUpdate : boolean, exitCode : number) : Promise<number> {
        if (!pruneAfterUpdate) {
            return exitCode;
        }

        Terminal.writeStatus(socket, terminalName, "statusPruningImages", "Pruning unused images...");
        run.recorder.note("Pruning unused images...");

        await sleep(500); // sleep to wait for terminal output finished

        const dockerParams = [ "image", "prune", "-f" ];
        if (pruneAllAfterUpdate) {
            dockerParams.push("-a");
        }

        exitCode = await Terminal.exec(this.server, socket, terminalName, "docker", dockerParams, "", run.recorder);
        if (exitCode !== 0) {
            throw new Error("Failed to prune images, please check the terminal output for more information.");
        }

        return exitCode;
    }

    /**
     * Whether this is the stack Dockge itself runs in.
     */
    async isSelfStack() : Promise<boolean> {
        return SelfStack.isSelfStack(this.name);
    }

    /**
     * Refuse what would stop Dockge itself, with nothing left running to start
     * it again.
     * @param action What was asked, for the message
     * @param command The compose command to run on the host instead
     * @param service The service it was asked for, when it was only one
     */
    protected async refuseIfSelf(action : string, command : string, service? : string) {
        const self = service === undefined ? await SelfStack.isSelfStack(this.name) : await SelfStack.isSelfService(this.name, service);

        if (self) {
            const what = service === undefined ? `the stack "${this.name}"` : `the service "${service}"`;
            throw new SelfStackError(`Dockge runs in ${what}, so it cannot ${action} it: nothing would be left to start it again. Run "docker compose ${command}${service ? " " + service : ""}" in the stack's folder on the host instead.`);
        }
    }

    /**
     * Hand something that would restart Dockge to the helper container, when
     * this is Dockge's own stack.
     * @param socket Client that asked for it, if any
     * @param args The docker command the helper should run
     * @param service The service it is for, when it is only one: only Dockge's
     * own service has to be handed over
     * @returns Whether it was handed over. False means this is any other stack,
     * and the caller carries on as usual.
     */
    protected async handOffIfSelf(socket : DockgeSocket | undefined, args : string[], service? : string) : Promise<boolean> {
        const self = service === undefined ? await SelfStack.isSelfStack(this.name) : await SelfStack.isSelfService(this.name, service);

        if (!self) {
            return false;
        }

        if (!this.isManagedByDockge) {
            throw new SelfStackError(`Dockge runs in the stack "${this.name}", which is not in the stacks folder, so it cannot restart it. Run "docker ${args.join(" ")}" in the stack's folder on the host instead.`);
        }

        const terminalName = getComposeTerminalName(socket?.endpoint ?? "", this.name);
        Terminal.writeStatus(socket, terminalName, "statusSelfHandOff", SELF_HAND_OFF_NOTE);

        await SelfStack.handOff(this.server.config.dataDir, {
            stackPath: this.path,
            args,
        });
        return true;
    }

    /**
     * Hand the last step of an update of Dockge's own stack to the helper
     * container. The images are pulled by then; recreating the containers is
     * what would stop Dockge.
     *
     * The update is written down before the hand-off, while Dockge can still
     * do it, and completed with the helper's result once Dockge is back.
     * @param socket Client that asked for the update, if any
     * @param terminalName Terminal the update runs under
     * @param run The update
     * @param args The docker command the helper should run
     * @param prune Prune unused images afterwards
     * @param pruneAll Prune all unused images, not only dangling ones
     */
    protected async handOffUpdate(socket : DockgeSocket | undefined, terminalName : string, run : UpdateRun, args : string[], prune : boolean, pruneAll : boolean) {
        Terminal.writeStatus(socket, terminalName, "statusSelfHandOff", SELF_HAND_OFF_NOTE);
        const historyId = await run.finish(undefined, SELF_HAND_OFF_NOTE);

        try {
            await SelfStack.handOff(this.server.config.dataDir, {
                stackPath: this.path,
                args,
                prune,
                pruneAll,
                historyId,
            });
        } catch (e) {
            if (historyId !== undefined) {
                const message = e instanceof Error ? e.message : String(e);
                await UpdateHistory.complete(historyId, false, message, new Date().toISOString(), message)
                    .catch((err) => log.error("update-history", err));
            }
            throw e;
        }
    }

    /**
     * The stack's recent log lines, as text: for the REST API and MCP, which
     * have no terminal to stream them to.
     * @param options What to read
     * @param options.service One service, or all of them when left out
     * @param options.tail How many lines per container, up to MAX_LOG_TAIL
     * @param options.since Only lines since then: a duration such as "30m" or a timestamp
     * @param options.timestamps Prefix each line with its time
     * @returns The lines, without colour codes, and whether they were cut short
     */
    async readLogs(options : { service? : string, tail? : number, since? : string, timestamps? : boolean } = {}) : Promise<{ logs : string, truncated : boolean }> {
        const tail = Math.min(Math.max(Math.floor(options.tail ?? 100), 1), MAX_LOG_TAIL);
        const args = this.isManagedByDockge ? [ "compose" ] : [ "compose", "-p", this.name ];
        args.push("logs", "--no-color", "--no-log-prefix", "--tail", String(tail));

        if (options.service === undefined || options.service === "") {
            // Several containers: keep the prefix that says which one wrote a line
            args.splice(args.indexOf("--no-log-prefix"), 1);
        }
        if (options.timestamps) {
            args.push("--timestamps");
        }
        if (options.since !== undefined && options.since !== "") {
            if (!/^[0-9A-Za-z:.+-]{1,40}$/.test(options.since)) {
                throw new ValidationError("since must be a duration such as 30m, or a timestamp");
            }
            args.push("--since", options.since);
        }
        if (options.service !== undefined && options.service !== "") {
            if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(options.service)) {
                throw new ValidationError("Invalid service name");
            }
            // "--" so a service name is never read as an option
            args.push("--", options.service);
        }

        const res = await childProcessAsync.spawn("docker", args, {
            ...(this.isManagedByDockge ? { cwd: this.path } : {}),
            encoding: "utf-8",
            maxBuffer: MAX_LOG_BYTES * 4,
        });

        let logs = res.stdout?.toString() ?? "";
        let truncated = false;
        if (logs.length > MAX_LOG_BYTES) {
            // Keep the end: the newest lines are the ones asked about
            logs = logs.slice(logs.length - MAX_LOG_BYTES);
            logs = logs.slice(logs.indexOf("\n") + 1);
            truncated = true;
        }

        return {
            logs,
            truncated,
        };
    }

    async joinCombinedTerminal(socket: DockgeSocket) {
        const terminalName = getCombinedTerminalName(socket.endpoint, this.name);
        const terminal = Terminal.getOrCreateTerminal(this.server, terminalName, "docker", [ "compose", "logs", "-f", "--tail", "100" ], this.path);
        terminal.enableKeepAlive = true;
        terminal.rows = COMBINED_TERMINAL_ROWS;
        terminal.cols = COMBINED_TERMINAL_COLS;
        terminal.join(socket);
        terminal.start();
    }

    async joinContainerTerminal(socket: DockgeSocket, serviceName: string, shell : string = "sh", index: number = 0) {
        const terminalName = getContainerTerminalName(socket.endpoint, this.name, serviceName, shell, index);
        let terminal = Terminal.getTerminal(terminalName);

        if (!terminal) {
            terminal = new InteractiveTerminal(this.server, terminalName, "docker", [ "compose", "exec", serviceName, shell ], this.path);
            terminal.enableKeepAlive = true;
            terminal.rows = TERMINAL_ROWS;
            log.debug("joinContainerTerminal", "Terminal created");
        }

        terminal.join(socket);
        terminal.start();
    }

    async joinContainerLog(socket: DockgeSocket, serviceName: string, index: number = 0) {
        const terminalName = getContainerLogName(socket.endpoint, this.name, serviceName, index);
        let terminal = Terminal.getTerminal(terminalName);

        if (!terminal) {
            terminal = new Terminal(this.server, terminalName, "docker", [ "compose", "logs", "-f", "--tail", "100", serviceName ], this.path);
            terminal.enableKeepAlive = true;
            terminal.rows = TERMINAL_ROWS;
            log.debug("joinContainerLog", "Terminal created");
        }

        terminal.join(socket);
        terminal.start();
    }
}

