import "dotenv/config";
import { MainRouter } from "./routers/main-router";
import { ApiRouter } from "./routers/api-router";
import { McpRouter } from "./routers/mcp-router";
import { basePathHref, injectBaseHref, normalizeBasePath, socketIOPath } from "../common/base-path";
import * as fs from "node:fs";
import { PackageJson } from "type-fest";
import { Database } from "./database";
import packageJSON from "../package.json";
import { log } from "./log";
import * as socketIO from "socket.io";
import express, { Express } from "express";
import { parse } from "ts-command-line-args";
import https from "https";
import http from "http";
import { Router } from "./router";
import { Socket } from "socket.io";
import { MainSocketHandler } from "./socket-handlers/main-socket-handler";
import { SocketHandler } from "./socket-handler";
import { Settings } from "./settings";
import checkVersion from "./check-version";
import dayjs from "dayjs";
import { R } from "redbean-node";
import { genSecret, isDev, LooseObject } from "../common/util-common";
import { generatePasswordHash } from "./password-hash";
import { Bean } from "redbean-node/dist/bean";
import { Arguments, clientIPFrom, Config, DockgeSocket } from "./util-server";
import { DockerSocketHandler } from "./agent-socket-handlers/docker-socket-handler";
import expressStaticGzip from "express-static-gzip";
import path from "path";
import { TerminalSocketHandler } from "./agent-socket-handlers/terminal-socket-handler";
import { Stack } from "./stack";
import { Cron } from "croner";
import { Trash } from "./trash";
import gracefulShutdown from "http-graceful-shutdown";
import User from "./models/user";
import childProcessAsync from "promisify-child-process";
import { AgentManager } from "./agent-manager";
import { AgentProxySocketHandler } from "./socket-handlers/agent-proxy-socket-handler";
import { AgentSocketHandler } from "./agent-socket-handler";
import { AgentSocket } from "../common/agent-socket";
import { ManageAgentSocketHandler } from "./socket-handlers/manage-agent-socket-handler";
import { AgentMaintenanceSocketHandler } from "./agent-socket-handlers/agent-maintenance-socket-handler";
import { AutoUpdateManager } from "./auto-update";
import { RegistryCredentialManager } from "./registry-credentials";
import { HostStatsMonitor } from "./host-stats";
import { UpdateHistorySocketHandler } from "./socket-handlers/update-history-socket-handler";
import { ApiKeySocketHandler } from "./socket-handlers/api-key-socket-handler";
import { AccountSecuritySocketHandler } from "./socket-handlers/account-security-socket-handler";
import { UpdateHistoryAgentSocketHandler } from "./agent-socket-handlers/update-history-socket-handler";
import { SelfStack } from "./self-stack";
import { UpdateHistory } from "./update-history";
import { ScheduleStatusData } from "../common/types";

export class DockgeServer {
    app : Express;
    httpServer : http.Server;
    packageJSON : PackageJson;
    io : socketIO.Server;
    config : Config;
    indexHTML : string = "";

    /**
     * List of express routers
     */
    routerList : Router[] = [
        new ApiRouter(),
        new McpRouter(),
        new MainRouter(),
    ];

    /**
     * List of socket handlers (no agent support)
     */
    socketHandlerList : SocketHandler[] = [
        new MainSocketHandler(),
        new ManageAgentSocketHandler(),
        new UpdateHistorySocketHandler(),
        new ApiKeySocketHandler(),
        new AccountSecuritySocketHandler(),
    ];

    agentProxySocketHandler = new AgentProxySocketHandler();

    /**
     * List of socket handlers (support agent)
     */
    agentSocketHandlerList : AgentSocketHandler[] = [
        new DockerSocketHandler(),
        new TerminalSocketHandler(),
        new AgentMaintenanceSocketHandler(),
        new UpdateHistoryAgentSocketHandler(),
    ];

    /**
     * Show Setup Page
     */
    needSetup = false;

    jwtSecret : string = "";

    stacksDir : string = "";

    /**
     * Schedules and runs automatic stack updates
     */
    autoUpdateManager : AutoUpdateManager = new AutoUpdateManager(this);

    /**
     * Resource usage of the machine this instance runs on
     */
    hostStatsMonitor : HostStatsMonitor;

    /**
     * When the image update check runs next, once it is scheduled
     */
    nextImageCheck : Date | null = null;

    /**
     * Connections to the agents for the REST API, which has no browser session
     * to borrow them from. Opened the first time the API needs an agent, then
     * kept open.
     */
    protected apiAgentManager? : Promise<AgentManager>;

    /**
     *
     */
    constructor() {
        // Catch unexpected errors here
        let unexpectedErrorHandler = (error : unknown) => {
            console.trace(error);
            console.error("If you keep encountering errors, please report to https://github.com/louislam/dockge");
        };
        process.addListener("unhandledRejection", unexpectedErrorHandler);
        process.addListener("uncaughtException", unexpectedErrorHandler);

        if (!process.env.NODE_ENV) {
            process.env.NODE_ENV = "production";
        }

        // Log NODE ENV
        log.info("server", "NODE_ENV: " + process.env.NODE_ENV);

        // Default stacks directory
        let defaultStacksDir;
        if (process.platform === "win32") {
            defaultStacksDir = "./stacks";
        } else {
            defaultStacksDir = "/opt/stacks";
        }

        // Define all possible arguments
        let args = parse<Arguments>({
            sslKey: {
                type: String,
                optional: true,
            },
            sslCert: {
                type: String,
                optional: true,
            },
            sslKeyPassphrase: {
                type: String,
                optional: true,
            },
            port: {
                type: Number,
                optional: true,
            },
            hostname: {
                type: String,
                optional: true,
            },
            dataDir: {
                type: String,
                optional: true,
            },
            stacksDir: {
                type: String,
                optional: true,
            },
            enableConsole: {
                type: Boolean,
                optional: true,
                defaultValue: false,
            },
            basePath: {
                type: String,
                optional: true,
            }
        });

        this.config = args as Config;

        // Load from environment variables or default values if args are not set
        this.config.sslKey = args.sslKey || process.env.DOCKGE_SSL_KEY || undefined;
        this.config.sslCert = args.sslCert || process.env.DOCKGE_SSL_CERT || undefined;
        this.config.sslKeyPassphrase = args.sslKeyPassphrase || process.env.DOCKGE_SSL_KEY_PASSPHRASE || undefined;
        this.config.port = args.port || Number(process.env.DOCKGE_PORT) || 5001;
        this.config.hostname = args.hostname || process.env.DOCKGE_HOSTNAME || undefined;
        this.config.dataDir = args.dataDir || process.env.DOCKGE_DATA_DIR || "./data/";
        this.config.stacksDir = args.stacksDir || process.env.DOCKGE_STACKS_DIR || defaultStacksDir;
        this.config.enableConsole = args.enableConsole || process.env.DOCKGE_ENABLE_CONSOLE === "true" || false;
        this.config.basePath = normalizeBasePath(args.basePath || process.env.DOCKGE_BASE_PATH);
        this.stacksDir = this.config.stacksDir;
        this.hostStatsMonitor = new HostStatsMonitor(this.stackDirFullPath);

        if (this.config.basePath) {
            log.info("server", `Base path: ${this.config.basePath}`);
        }

        log.debug("server", this.config);

        this.packageJSON = packageJSON as PackageJson;

        try {
            // The assets are built as relative URLs, so the browser is told
            // here what to resolve them against
            this.indexHTML = injectBaseHref(fs.readFileSync("./frontend-dist/index.html").toString(), this.config.basePath);
        } catch (e) {
            // "dist/index.html" is not necessary for development
            if (process.env.NODE_ENV !== "development") {
                log.error("server", "Error: Cannot find 'frontend-dist/index.html', did you install correctly?");
                process.exit(1);
            }
        }

        // Create express
        this.app = express();

        // Create HTTP server
        if (this.config.sslKey && this.config.sslCert) {
            log.info("server", "Server Type: HTTPS");
            this.httpServer = https.createServer({
                key: fs.readFileSync(this.config.sslKey),
                cert: fs.readFileSync(this.config.sslCert),
                passphrase: this.config.sslKeyPassphrase,
            }, this.app);
        } else {
            log.info("server", "Server Type: HTTP");
            this.httpServer = http.createServer(this.app);
        }

        // Binding Routers
        for (const router of this.routerList) {
            this.app.use(this.config.basePath || "/", router.create(this.app, this));
        }

        // index.html is only ever served from memory, with the base path written
        // into it. The copy on disk still says <base href="/">, so serving that
        // one would send the browser looking for the assets at the root.
        this.app.get(`${this.config.basePath}/index.html`, (_request, response) => {
            response.send(this.indexHTML);
        });

        // Static files
        this.app.use(this.config.basePath || "/", expressStaticGzip("frontend-dist", {
            enableBrotli: true,
            // Same reason: a request for the directory must fall through to the
            // handlers above rather than be answered with the file on disk
            index: false,
        }));

        // Someone who typed the bare domain has no way of knowing about the
        // prefix, so send them to it rather than showing them an empty app
        if (this.config.basePath) {
            this.app.get("/", (_request, response) => {
                response.redirect(basePathHref(this.config.basePath));
            });
        }

        // Universal Route Handler, must be at the end of all express routes.
        this.app.get("*", async (_request, response) => {
            response.send(this.indexHTML);
        });

        // Allow all CORS origins in development
        let cors = undefined;
        if (isDev) {
            cors = {
                origin: "*",
            };
        }

        // Turning the origin check off is a real reduction in protection, so it
        // is said once at startup rather than only in debug output
        if (!isDev && process.env.UPTIME_KUMA_WS_ORIGIN_CHECK && !process.env.DOCKGE_WS_ORIGIN_CHECK) {
            log.warn("server", "UPTIME_KUMA_WS_ORIGIN_CHECK is set but is no longer read; it is now DOCKGE_WS_ORIGIN_CHECK. "
                + "The origin check is therefore ON. If the socket connection now fails, rename the variable.");
        }

        if (!isDev && process.env.DOCKGE_WS_ORIGIN_CHECK === "bypass") {
            log.warn("server", "DOCKGE_WS_ORIGIN_CHECK=bypass: the WebSocket origin check is disabled. "
                + "Any site a logged-in user visits can drive this instance's API. Unset it unless you know you need it.");
        }

        // Create Socket.io
        this.io = new socketIO.Server(this.httpServer, {
            path: socketIOPath(this.config.basePath),
            cors,
            allowRequest: (req, callback) => {
                let isOriginValid = true;
                // Named for Dockge on purpose. This used to read
                // UPTIME_KUMA_WS_ORIGIN_CHECK, inherited from Uptime Kuma: a
                // variable set for a different application - a shared .env, a
                // compose env_file - silently turned off this instance's origin
                // check, which is what stops another site from driving the
                // socket API with a logged-in user's browser.
                const bypass = isDev || process.env.DOCKGE_WS_ORIGIN_CHECK === "bypass";

                if (!bypass) {
                    let host = req.headers.host;

                    // If this is set, it means the request is from the browser
                    let origin = req.headers.origin;

                    // If this is from the browser, check if the origin is allowed
                    if (origin) {
                        try {
                            let originURL = new URL(origin);

                            if (host !== originURL.host) {
                                isOriginValid = false;
                                log.error("auth", `Origin (${origin}) does not match host (${host}), IP: ${req.socket.remoteAddress}`);
                            }
                        } catch (e) {
                            // Invalid origin url, probably not from browser
                            isOriginValid = false;
                            log.error("auth", `Invalid origin url (${origin}), IP: ${req.socket.remoteAddress}`);
                        }
                    } else {
                        log.info("auth", `Origin is not set, IP: ${req.socket.remoteAddress}`);
                    }
                } else {
                    log.debug("auth", "Origin check is bypassed");
                }

                callback(null, isOriginValid);
            }
        });

        this.io.on("connection", async (socket: Socket) => {
            let dockgeSocket = socket as DockgeSocket;
            dockgeSocket.instanceManager = new AgentManager(dockgeSocket);
            dockgeSocket.emitAgent = (event : string, ...args : unknown[]) => {
                let obj = args[0];
                if (typeof(obj) === "object") {
                    let obj2 = obj as LooseObject;
                    obj2.endpoint = dockgeSocket.endpoint;
                }
                dockgeSocket.emit("agent", event, ...args);
            };

            if (typeof(socket.request.headers.endpoint) === "string") {
                dockgeSocket.endpoint = socket.request.headers.endpoint;
            } else {
                dockgeSocket.endpoint = "";
            }

            if (socket.request.headers["dockge-origin"] === "api") {
                dockgeSocket.origin = "api";
            }

            if (dockgeSocket.endpoint) {
                log.info("server", "Socket connected (agent), as endpoint " + dockgeSocket.endpoint);
            } else {
                log.info("server", "Socket connected (direct)");
            }

            this.sendInfo(dockgeSocket, true);

            if (this.needSetup) {
                log.info("server", "Redirect to setup page");
                dockgeSocket.emit("setup");
            }

            // Create socket handlers (original, no agent support)
            for (const socketHandler of this.socketHandlerList) {
                socketHandler.create(dockgeSocket, this);
            }

            // Create Agent Socket
            let agentSocket = new AgentSocket();

            // Create agent socket handlers
            for (const socketHandler of this.agentSocketHandlerList) {
                socketHandler.create(dockgeSocket, this, agentSocket);
            }

            // Create agent proxy socket handlers
            this.agentProxySocketHandler.create2(dockgeSocket, this, agentSocket);

            // ***************************
            // Better do anything after added all socket handlers here
            // ***************************

            log.debug("auth", "check auto login");
            if (await Settings.get("disableAuth")) {
                log.info("auth", "Disabled Auth: auto login to admin");
                this.afterLogin(dockgeSocket, await R.findOne("user") as User);
                dockgeSocket.emit("autoLogin");
            } else {
                log.debug("auth", "need auth");
            }

            // Socket disconnect
            dockgeSocket.on("disconnect", () => {
                log.info("server", "Socket disconnected!");
                dockgeSocket.instanceManager.disconnectAll();
            });

        });

        this.io.on("disconnect", () => {

        });

        /**
        if (isDev) {
            setInterval(() => {
                log.debug("terminal", "Terminal count: " + Terminal.getTerminalCount());
            }, 5000);
        }
        */
    }

    async afterLogin(socket : DockgeSocket, user : User) {
        socket.userID = user.id;
        socket.join(user.id.toString());

        // Awaited, so this - the first "info" carrying the version, the one at
        // connect time hides it - is on its way before the caller acknowledges
        // the login. Another Dockge reads the version from it to decide what it
        // may ask this instance to do.
        await this.sendInfo(socket);

        this.sendStackListAfterLogin().catch((e) => log.error("server", e));

        // So the dashboard has figures straight away, not up to 5 seconds later
        this.sendHostStats(socket).catch((e) => log.error("server", e));
        this.sendScheduleStatus(socket);

        socket.instanceManager.sendAgentList();

        // Also connect to other dockge instances
        socket.instanceManager.connectAll();
    }

    /**
     *
     */
    async serve() {
        // Create all the necessary directories
        this.initDataDir();

        // Connect to database
        try {
            await Database.init(this);
        } catch (e) {
            if (e instanceof Error) {
                log.error("server", "Failed to prepare your database: " + e.message);
            }
            process.exit(1);
        }

        // An update of Dockge's own stack was finished by a helper container
        // while Dockge restarted: write down how that went. Not awaited: the
        // helper can still be at work, and Dockge is not held up waiting for it.
        SelfStack.finishPendingHandOff(this.config.dataDir, (id, success, output, completedAt) => {
            return UpdateHistory.complete(id, success, output, completedAt);
        }).catch((e) => log.error("self-stack", e));

        // Initialize notification manager
        log.info("server", "Initializing notification manager...");
        await Stack.notificationManager.loadSettings();

        // Make the stored registry logins available to skopeo and the docker CLI
        try {
            await RegistryCredentialManager.INSTANCE.init(this.config.dataDir);
        } catch (e) {
            log.error("server", "Failed to prepare the registry logins: " + e);
        }

        // First time setup if needed
        let jwtSecretBean = await R.findOne("setting", " `key` = ? ", [
            "jwtSecret",
        ]);

        if (! jwtSecretBean) {
            log.info("server", "JWT secret is not found, generate one.");
            jwtSecretBean = await this.initJWTSecret();
            log.info("server", "Stored JWT secret into database");
        } else {
            log.debug("server", "Load JWT secret from database.");
        }

        this.jwtSecret = jwtSecretBean.value;

        const userCount = (await R.knex("user").count("id as count").first()).count;

        log.debug("server", "User count: " + userCount);

        // If there is no record in user table, it is a new Dockge instance, need to setup
        if (userCount == 0) {
            log.info("server", "No user, need setup");
            this.needSetup = true;
        }

        // Listen
        this.httpServer.listen(this.config.port, this.config.hostname, () => {
            if (this.config.hostname) {
                log.info( "server", `Listening on ${this.config.hostname}:${this.config.port}`);
            } else {
                log.info("server", `Listening on ${this.config.port}`);
            }

            // Run every 10 seconds
            Cron("*/10 * * * * *", {
                protect: true,  // Enabled over-run protection.
            }, () => {
                //log.debug("server", "Cron job running");
                this.sendStackList(true);
            });

            // Every 5 seconds, which is also the stretch of time each CPU
            // figure covers
            Cron("*/5 * * * * *", {
                protect: true,
            }, async () => {
                this.hostStatsMonitor.sampleCpu();
                await this.sendHostStats();
            });

            // The times only move when a run starts or the settings change, both
            // of which push them straight away; this catches anything else
            Cron("0 * * * * *", {
                protect: true,
            }, () => {
                this.sendScheduleStatus();
            });

            // Empty the trash of stacks kept past the retention period, once now
            // and then every hour
            this.purgeTrash();
            Cron("0 0 * * * *", {
                protect: true,
            }, () => this.purgeTrash());

            // When a new Dockge version is detected, push info to all connected clients
            checkVersion.onUpdateFound = () => {
                for (const rawSocket of this.io.sockets.sockets.values()) {
                    let dockgeSocket = rawSocket as DockgeSocket;
                    if (dockgeSocket.userID) {
                        this.sendInfo(dockgeSocket);
                    }
                }
            };
            checkVersion.startInterval();

            // Schedule automatic stack updates (if enabled in settings)
            this.autoUpdateManager.schedule().catch((e) => log.error("auto-update", e));

            // Update stack properties every 5 Minutes
            setTimeout(
                () => {
                    this.updateStackData(5 * 60 * 1000);
                },
                5 * 60 * 1000
            );

            // Start first ImageUpdateCheck 1 min. after startup, and then every 3 hours
            this.nextImageCheck = new Date(Date.now() + 60 * 1000);
            setTimeout(
                () => {
                    this.updateAvailableStackImageUpdates(3 * 60 * 60 * 1000);
                },
                60 * 1000
            );
        });

        gracefulShutdown(this.httpServer, {
            signals: "SIGINT SIGTERM",
            timeout: 30000,                   // timeout: 30 secs
            development: false,               // not in dev mode
            forceExit: true,                  // triggers process.exit() at the end of shutdown process
            onShutdown: this.shutdownFunction,     // shutdown function (async) - e.g. for cleanup DB, ...
            finally: this.finalFunction,            // finally function (sync) - e.g. for logging
        });

    }

    /**
     * Emits the version information to the client.
     * @param socket Socket.io socket instance
     * @param hideVersion Should we hide the version information in the response?
     * @returns
     */
    async sendInfo(socket : Socket, hideVersion = false) {
        let versionProperty;
        let isContainer;
        let hasUpdate;
        let latestVersion;
        let latestRelease;

        if (!hideVersion) {
            versionProperty = packageJSON.version;
            isContainer = (process.env.DOCKGE_IS_CONTAINER === "1");
            hasUpdate = checkVersion.hasUpdate;
            latestVersion = checkVersion.latestVersion;
            latestRelease = checkVersion.latestRelease;
        }

        socket.emit("info", {
            version: versionProperty,
            isContainer,
            hasUpdate,
            latestVersion,
            latestRelease,
            primaryHostname: await Settings.get("primaryHostname"),
            //serverTimezone: await this.getTimezone(),
            //serverTimezoneOffset: this.getTimezoneOffset(),
        });
    }

    /**
     * Get the IP of the client connected to the socket
     * @param {Socket} socket Socket to query
     * @returns IP of client
     */
    async getClientIP(socket : Socket) : Promise<string> {
        return clientIPFrom(socket.client.conn.remoteAddress, socket.client.conn.request.headers, !!await Settings.get("trustProxy"));
    }

    /**
     * Attempt to get the current server timezone
     * If this fails, fall back to environment variables and then make a
     * guess.
     * @returns {Promise<string>} Current timezone
     */
    async getTimezone() {
        // From process.env.TZ
        try {
            if (process.env.TZ) {
                this.checkTimezone(process.env.TZ);
                return process.env.TZ;
            }
        } catch (e) {
            if (e instanceof Error) {
                log.warn("timezone", e.message + " in process.env.TZ");
            }
        }

        const timezone = await Settings.get("serverTimezone");

        // From Settings
        try {
            log.debug("timezone", "Using timezone from settings: " + timezone);
            if (timezone) {
                this.checkTimezone(timezone);
                return timezone;
            }
        } catch (e) {
            if (e instanceof Error) {
                log.warn("timezone", e.message + " in settings");
            }
        }

        // Guess
        try {
            const guess = dayjs.tz.guess();
            log.debug("timezone", "Guessing timezone: " + guess);
            if (guess) {
                this.checkTimezone(guess);
                return guess;
            } else {
                return "UTC";
            }
        } catch (e) {
            // Guess failed, fall back to UTC
            log.debug("timezone", "Guessed an invalid timezone. Use UTC as fallback");
            return "UTC";
        }
    }

    /**
     * Get the current offset
     * @returns {string} Time offset
     */
    getTimezoneOffset() {
        return dayjs().format("Z");
    }

    /**
     * Throw an error if the timezone is invalid
     * @param {string} timezone Timezone to test
     * @returns {void}
     * @throws The timezone is invalid
     */
    checkTimezone(timezone : string) {
        try {
            dayjs.utc("2013-11-18 11:55").tz(timezone).format();
        } catch (e) {
            throw new Error("Invalid timezone:" + timezone);
        }
    }

    /**
     * Initialize the data directory
     */
    initDataDir() {
        if (! fs.existsSync(this.config.dataDir)) {
            fs.mkdirSync(this.config.dataDir, { recursive: true });
        }

        // Check if a directory
        if (!fs.lstatSync(this.config.dataDir).isDirectory()) {
            throw new Error(`Fatal error: ${this.config.dataDir} is not a directory`);
        }

        // Create data/stacks directory
        if (!fs.existsSync(this.stacksDir)) {
            fs.mkdirSync(this.stacksDir, { recursive: true });
        }

        log.info("server", `Data Dir: ${this.config.dataDir}`);
    }

    /**
     * Init or reset JWT secret
     * @returns  JWT secret
     */
    async initJWTSecret() : Promise<Bean> {
        let jwtSecretBean = await R.findOne("setting", " `key` = ? ", [
            "jwtSecret",
        ]);

        if (!jwtSecretBean) {
            jwtSecretBean = R.dispense("setting");
            jwtSecretBean.key = "jwtSecret";
        }

        jwtSecretBean.value = await generatePasswordHash(genSecret());
        await R.store(jwtSecretBean);
        return jwtSecretBean;
    }

    /**
     * Check every managed stack for image updates, then schedule the next run.
     *
     * Reading the stack list fails as a whole whenever docker is unreachable - a
     * daemon restart is enough. The next run is therefore scheduled in a finally,
     * so one such failure costs a single cycle instead of stopping the checks
     * until Dockge is restarted.
     * @param updatePeriod How long to wait before the next run
     */
    async updateAvailableStackImageUpdates(updatePeriod: number) {
        try {
            const stackList = await Stack.getStackList(this, true);
            for (const stack of stackList.values()) {
                if (stack.isManagedByDockge) {
                    // Not updateImageInfos() on its own: that reads whatever service
                    // list the stack happens to hold, which is empty until something
                    // else fills it in, and it leaves the "update available" flags
                    // showing what the previous check found.
                    await stack.refreshImageUpdateStatus();
                }
            }
            log.info("checkImageUpdates", "Check for image updates finished.");
        } catch (e) {
            log.error("checkImageUpdates", "Check for image updates failed, trying again next time: " + e);
        } finally {
            this.nextImageCheck = new Date(Date.now() + updatePeriod);
            this.sendScheduleStatus();
            setTimeout(
                () => {
                    this.updateAvailableStackImageUpdates(updatePeriod);
                },
                updatePeriod
            );
        }
    }

    /**
     * Refresh the data of every managed stack, then schedule the next run.
     *
     * Scheduled in a finally for the same reason as
     * {@link updateAvailableStackImageUpdates}.
     * @param updatePeriod How long to wait before the next run
     */
    async updateStackData(updatePeriod: number) {
        try {
            const stackList = await Stack.getStackList(this, true);
            for (const stack of stackList.values()) {
                if (stack.isManagedByDockge) {
                    await stack.updateData();
                }
            }
            log.debug("updateStackData", "Update all stacks finished.");
        } catch (e) {
            log.error("updateStackData", "Updating the stack data failed, trying again next time: " + e);
        } finally {
            setTimeout(
                () => {
                    this.updateStackData(updatePeriod);
                },
                updatePeriod
            );
        }
    }

    /**
     * Send stack list to all connected sockets
     * @param useCache
     */
    /**
     * Remove what has been in the trash longer than the retention period.
     * A failure is only logged: the next run tries again.
     */
    async purgeTrash() {
        try {
            const removed = await new Trash(this.stacksDir).purgeExpired(await Trash.retentionDays());
            for (const id of removed) {
                log.info("trash", `Removed ${id} from the trash for good`);
            }
        } catch (e) {
            log.warn("trash", `Could not empty the trash: ${e}`);
        }
    }

    /**
     * Send the stack list after a login: the cached one first, which takes a
     * fraction of the time, so there is something to see while the stacks
     * directory is scanned for the fresh one.
     */
    async sendStackListAfterLogin() {
        if (Stack.hasCachedList) {
            await this.sendStackList(true);
        }
        await this.sendStackList();
    }

    async sendStackList(useCache = false) {
        let socketList = this.io.sockets.sockets.values();

        let stackList;

        for (let socket of socketList) {
            let dockgeSocket = socket as DockgeSocket;

            // Check if the room is a number (user id)
            if (this.wantsPushes(dockgeSocket)) {

                // Get the list only if there is a logged in user
                if (!stackList) {
                    stackList = await Stack.getStackList(this, useCache);
                }

                let map : Map<string, object> = new Map();

                for (let [ stackName, stack ] of stackList) {
                    map.set(stackName, stack.getSimpleData(dockgeSocket.endpoint));
                }

                log.debug("server", "Send stack list to user: " + dockgeSocket.id + " (" + dockgeSocket.endpoint + ")");
                dockgeSocket.emitAgent("stackList", {
                    ok: true,
                    stackList: Object.fromEntries(map),
                });
            }
        }
    }

    /**
     * Send the resource usage of this machine to every logged in socket, or
     * only the one given.
     *
     * A socket logged in from another Dockge passes it on to the browser it
     * connected for, which is how the dashboard gets it for each agent. An
     * agent older than 2.2.0 sends nothing, and so shows nothing.
     * @param socket The socket to send it to, if only one
     */
    async sendHostStats(socket? : DockgeSocket) {
        const socketList = socket ? [ socket ] : this.io.sockets.sockets.values();

        let hostStats;

        for (const rawSocket of socketList) {
            const dockgeSocket = rawSocket as DockgeSocket;

            if (this.wantsPushes(dockgeSocket)) {
                hostStats ??= await this.hostStatsMonitor.getData();

                dockgeSocket.emitAgent("hostStats", {
                    ok: true,
                    hostStats,
                });
            }
        }
    }

    /**
     * The REST API's connections to the agents, opened if they are not yet.
     */
    getApiAgentManager() : Promise<AgentManager> {
        if (!this.apiAgentManager) {
            const pending = (async () => {
                const manager = new AgentManager(undefined, "api");
                await manager.connectAll();
                return manager;
            })();
            this.apiAgentManager = pending;

            // Reading the agent list can fail, and a failure kept here would
            // fail every later request that needs an agent as well
            pending.catch(() => {
                if (this.apiAgentManager === pending) {
                    this.apiAgentManager = undefined;
                }
            });
        }
        return this.apiAgentManager;
    }

    /**
     * Drop the REST API's connections to the agents, after an agent has been
     * added or removed. They are opened again, to the agents there are now,
     * the next time the API needs them.
     */
    resetApiAgentManager() {
        const previous = this.apiAgentManager;
        this.apiAgentManager = undefined;
        previous?.then((manager) => manager.disconnectAll()).catch(() => {});
    }

    /**
     * When this instance next checks for image updates and next runs auto
     * update.
     */
    getScheduleStatus() : ScheduleStatusData {
        const nextAutoUpdate = this.autoUpdateManager.nextRun();
        return {
            nextImageCheck: this.nextImageCheck?.toISOString() ?? null,
            nextAutoUpdate: nextAutoUpdate?.toISOString() ?? null,
        };
    }

    /**
     * Whether a socket is sent what this instance pushes on its own: the stack
     * list, host stats and schedule.
     *
     * Not the connection another Dockge's REST API keeps to this one. It only
     * ever asks and waits for the answer, and it stays open for good, so on an
     * agent nobody has open in a browser the pushes would otherwise keep
     * reading the stack list and the host's usage, every few seconds, for
     * nobody.
     * @param socket The socket
     */
    protected wantsPushes(socket : DockgeSocket) : boolean {
        return !!socket.userID && socket.origin !== "api";
    }

    /**
     * Send when this instance next does its scheduled work to every logged in
     * socket, or only the one given. Relayed to the dashboard like the host
     * stats; an agent older than 2.2.0 sends none.
     * @param socket The socket to send it to, if only one
     */
    sendScheduleStatus(socket? : DockgeSocket) {
        const socketList = socket ? [ socket ] : this.io.sockets.sockets.values();
        const scheduleStatus = this.getScheduleStatus();

        for (const rawSocket of socketList) {
            const dockgeSocket = rawSocket as DockgeSocket;

            if (this.wantsPushes(dockgeSocket)) {
                dockgeSocket.emitAgent("scheduleStatus", {
                    ok: true,
                    scheduleStatus,
                });
            }
        }
    }

    async getDockerNetworkList() : Promise<string[]> {
        let res = await childProcessAsync.spawn("docker", [ "network", "ls", "--format", "{{.Name}}" ], {
            encoding: "utf-8",
        });

        if (!res.stdout) {
            return [];
        }

        let list = res.stdout.toString().split("\n");

        // Remove empty string item
        list = list.filter((item) => {
            return item !== "";
        }).sort((a, b) => {
            return a.localeCompare(b);
        });

        return list;
    }

    async getContainerInspectData(containerName : string): Promise<string> {
        try {
            let res = await childProcessAsync.spawn("docker", [ "inspect", "--format", "json", containerName ], {
                encoding: "utf-8",
            });

            if (res.stdout) {
                return res.stdout?.toString();
            }
        } catch (e) {
            log.error("getDockerStats", e);
        }

        return "";
    }

    get stackDirFullPath() {
        return path.resolve(this.stacksDir);
    }

    /**
     * Shutdown the application
     * Stops all monitors and closes the database connection.
     * @param signal The signal that triggered this function to be called.
     */
    async shutdownFunction(signal : string | undefined) {
        log.info("server", "Shutdown requested");
        log.info("server", "Called signal: " + signal);

        // TODO: Close all terminals?

        await Database.close();
        Settings.stopCacheCleaner();
    }

    /**
     * Final function called before application exits
     */
    finalFunction() {
        log.info("server", "Graceful shutdown successful!");
    }

    /**
     * Force connected sockets of a user to refresh and disconnect.
     * Used for resetting password.
     * @param {string} userID
     * @param {string?} currentSocketID
     */
    disconnectAllSocketClients(userID: number | undefined, currentSocketID? : string) {
        for (const rawSocket of this.io.sockets.sockets.values()) {
            let socket = rawSocket as DockgeSocket;
            if ((!userID || socket.userID === userID) && socket.id !== currentSocketID) {
                try {
                    socket.emit("refresh");
                    socket.disconnect();
                } catch (e) {

                }
            }
        }
    }

    isSSL() {
        return this.config.sslKey && this.config.sslCert;
    }

    getLocalWebSocketURL() {
        const protocol = this.isSSL() ? "wss" : "ws";
        const host = this.config.hostname || "localhost";
        return `${protocol}://${host}:${this.config.port}`;
    }

}
