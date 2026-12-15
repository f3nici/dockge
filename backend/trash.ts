import fs, { promises as fsAsync } from "fs";
import path from "path";
import { log } from "./log";
import { Settings } from "./settings";
import { ValidationError } from "./util-server";

/**
 * Deleted stacks are moved here, inside the stacks directory, instead of being
 * removed. The leading dot keeps it out of the stack list: it has no compose
 * file of its own, and no stack name can start with a dot.
 *
 * Being inside the stacks directory is what makes the move a rename on the
 * same filesystem in the usual case, so even a stack with gigabytes of data
 * beside its compose file goes to the trash instantly.
 */
export const TRASH_DIR_NAME = ".trash";

/** How long a deleted stack is kept when nothing else is set */
export const DEFAULT_TRASH_RETENTION_DAYS = 30;

/** The longest a deleted stack can be kept, ten years */
export const MAX_TRASH_RETENTION_DAYS = 3650;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * One trash entry is "<stack name>--<time it was deleted, in ms>". The name
 * part is greedy, so a stack whose own name has "--" in it still parses.
 */
const ENTRY_PATTERN = /^([A-Za-z0-9_-]+)--(\d{10,16})$/;

export interface TrashItem {
    /** The folder name in the trash, which is what restore and delete take */
    id: string;
    /** The stack's name, which it gets back when restored */
    name: string;
    /** When it was deleted, in ms since the epoch */
    deletedAt: number;
    /** When it will be removed for good, or null when it stays until emptied */
    expiresAt: number | null;
}

/**
 * The retention period as a whole number of days, whatever was stored.
 * 0 turns the trash off: a deleted stack is removed straight away, as it was
 * before there was a trash.
 * @param value The stored setting
 */
export function parseRetentionDays(value : unknown) : number {
    if (value === null || value === undefined || value === "") {
        return DEFAULT_TRASH_RETENTION_DAYS;
    }

    const days = Number(value);

    if (!Number.isFinite(days) || days < 0) {
        return DEFAULT_TRASH_RETENTION_DAYS;
    }

    return Math.min(Math.floor(days), MAX_TRASH_RETENTION_DAYS);
}

/**
 * Read a trash folder name back into the stack it held.
 * @param id The folder name
 * @returns The stack's name and when it was deleted, or null for anything
 * that is not a trash entry
 */
export function parseTrashId(id : string) : { name: string, deletedAt: number } | null {
    const match = ENTRY_PATTERN.exec(id);

    if (!match) {
        return null;
    }

    return {
        name: match[1],
        deletedAt: Number(match[2]),
    };
}

/**
 * The trash of one stacks directory.
 *
 * Every method takes the retention it should apply, so the folder handling can
 * be tested without a database; {@link Trash.retentionDays} reads the setting.
 */
export class Trash {
    readonly dir : string;

    constructor(readonly stacksDir : string) {
        this.dir = path.join(stacksDir, TRASH_DIR_NAME);
    }

    /** The retention setting of this Dockge */
    static async retentionDays() : Promise<number> {
        return parseRetentionDays(await Settings.get("trashRetentionDays"));
    }

    /**
     * Move a stack's folder into the trash.
     * @param stackPath The stack's folder
     * @param name The stack's name
     * @param now The time to record as when it was deleted
     * @returns The trash entry's id
     */
    async add(stackPath : string, name : string, now = Date.now()) : Promise<string> {
        if (!parseTrashId(`${name}--${now}`)) {
            throw new ValidationError(`Cannot move "${name}" to the trash`);
        }

        await fsAsync.mkdir(this.dir, { recursive: true });

        // Two deletes of a stack by the same name in the same millisecond is
        // only a test's doing, but it must not overwrite the first
        let deletedAt = now;
        while (fs.existsSync(path.join(this.dir, `${name}--${deletedAt}`))) {
            deletedAt++;
        }

        const id = `${name}--${deletedAt}`;
        await Trash.move(stackPath, path.join(this.dir, id));
        return id;
    }

    /**
     * What is in the trash, newest first.
     * @param retentionDays The retention setting, to work out when each goes
     */
    async list(retentionDays : number) : Promise<TrashItem[]> {
        let entries : string[];

        try {
            entries = await fsAsync.readdir(this.dir);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") {
                return [];
            }
            throw e;
        }

        const items : TrashItem[] = [];

        for (const id of entries) {
            const parsed = parseTrashId(id);
            if (!parsed) {
                continue;
            }

            items.push({
                id,
                name: parsed.name,
                deletedAt: parsed.deletedAt,
                expiresAt: retentionDays > 0 ? parsed.deletedAt + retentionDays * DAY_MS : null,
            });
        }

        return items.sort((a, b) => b.deletedAt - a.deletedAt);
    }

    /**
     * Move a stack back out of the trash, under the name it had.
     * @param id The trash entry
     * @returns The stack's name
     */
    async restore(id : string) : Promise<string> {
        const source = this.entryPath(id);
        const name = parseTrashId(id)!.name;
        const target = path.join(this.stacksDir, name);

        if (fs.existsSync(target)) {
            throw new ValidationError(`A stack named "${name}" already exists. Rename or delete it first, then restore this one.`);
        }

        await Trash.move(source, target);
        return name;
    }

    /**
     * Remove one entry for good.
     * @param id The trash entry
     */
    async remove(id : string) : Promise<void> {
        await fsAsync.rm(this.entryPath(id), {
            recursive: true,
            force: true,
        });
    }

    /**
     * Remove everything in the trash for good.
     * @returns How many stacks were removed
     */
    async empty() : Promise<number> {
        const items = await this.list(0);
        for (const item of items) {
            await this.remove(item.id);
        }
        return items.length;
    }

    /**
     * Remove what has been in the trash longer than the retention period.
     * @param retentionDays The retention setting. 0 turns the trash off for
     * new deletes, but leaves what is already in it until it is emptied by
     * hand, so switching it off never throws anything away by surprise.
     * @param now The current time
     * @returns The ids removed
     */
    async purgeExpired(retentionDays : number, now = Date.now()) : Promise<string[]> {
        const removed : string[] = [];

        for (const item of await this.list(retentionDays)) {
            if (item.expiresAt !== null && item.expiresAt <= now) {
                await this.remove(item.id);
                removed.push(item.id);
            }
        }

        return removed;
    }

    /**
     * The folder of a trash entry, after checking that the id names one.
     * @param id The trash entry, as list() gave it
     */
    private entryPath(id : unknown) : string {
        if (typeof id !== "string" || !parseTrashId(id) || path.basename(id) !== id) {
            throw new ValidationError("Not an item in the trash");
        }

        const entry = path.join(this.dir, id);

        if (!fs.existsSync(entry)) {
            throw new ValidationError("That item is no longer in the trash");
        }

        return entry;
    }

    /**
     * Rename a folder, or copy it and remove the original when the two places
     * are on different filesystems, as they are when each stack is its own
     * mounted dataset.
     * @param from The folder to move
     * @param to Where it goes
     */
    private static async move(from : string, to : string) : Promise<void> {
        try {
            await fsAsync.rename(from, to);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EXDEV") {
                throw e;
            }

            log.info("trash", `${from} is on another filesystem, so it is copied rather than moved`);
            await fsAsync.cp(from, to, {
                recursive: true,
                preserveTimestamps: true,
                verbatimSymlinks: true,
            });
            await fsAsync.rm(from, {
                recursive: true,
                force: true,
            });
        }
    }
}
