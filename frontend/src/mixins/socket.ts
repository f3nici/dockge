import { io } from "socket.io-client";
import { Socket } from "socket.io-client";
import { defineComponent } from "vue";
import jwtDecode from "jwt-decode";
import { AgentSocket } from "../../../common/agent-socket";
import { AgentData, HostStatsData, ScheduleStatusData, SimpleStackData } from "../../../common/types";
import { formatInTimezone, StackFilter, StackStatusInfo } from "../../../common/util-common";
import { answerIfOffline } from "../../../common/offline-emit";
import { basePathFromURL, socketIOPath } from "../../../common/base-path";
import { forgetConsoleTabID } from "../util-frontend";

let socket : Socket;

/** Set at the first connect; see answerIfOffline() */
let hasConnected = false;

/**
 * What a bound terminal has to offer this mixin. The Terminal component binds
 * itself rather than its xterm instance, so it can see everything written to it
 * (the log filter needs the lines it is not currently showing).
 */
export interface TerminalSink {
    write(data : string) : void;

    /** The process behind the terminal has exited */
    exit?(exitCode : number) : void;
}

let terminalMap : Map<string, TerminalSink> = new Map();

export default defineComponent({
    data() {
        return {
            socketIO: {
                token: null,
                firstConnect: true,
                connected: false,
                connectCount: 0,
                initedSocketIO: false,
                connectionErrorMsg: `${this.$t("Cannot connect to the socket server.")} ${this.$t("Reconnecting...")}`,
                showReverseProxyGuide: true,
                connecting: false,
            },
            info: {

            },
            remember: (localStorage.remember !== "0"),
            loggedIn: false,
            allowLoginDialog: false,
            username: null,
            composeTemplate: "",

            stackList: {},

            stackFilter: new StackFilter(),

            // All stack list from all agents
            allAgentStackList: {} as Record<string, object>,

            // online / offline / connecting
            agentStatusList: {

            },

            // Resource usage of the machine each endpoint runs on, by endpoint
            hostStatsList: {} as Record<string, HostStatsData>,

            // When each endpoint next checks for image updates and runs auto
            // update, by endpoint
            scheduleStatusList: {} as Record<string, ScheduleStatusData>,

            // By endpoint, goes up each time its connection is made again and
            // ready for use: logged in, for this server, and back online, for
            // an agent. Terminals attached to a shell watch it to attach again,
            // since the server only knows them by the connection they had.
            connectionGenerations: {} as Record<string, number>,

            // Agent List
            agentList: {

            },
        };
    },
    computed: {

        agentCount() {
            return Object.keys(this.agentList).length;
        },

        completeStackList(): Record<string, SimpleStackData> {
            let list : Record<string, SimpleStackData> = {};

            for (let stackName in this.stackList) {
                list[stackName + "_"] = this.stackList[stackName];
            }

            for (let endpoint in this.allAgentStackList) {
                let instance = this.allAgentStackList[endpoint];
                for (let stackName in instance.stackList) {
                    list[stackName + "_" + endpoint] = instance.stackList[stackName];
                }
            }
            return list;
        },

        usernameFirstChar() {
            if (typeof this.username == "string" && this.username.length >= 1) {
                return this.username.charAt(0).toUpperCase();
            } else {
                return "🐬";
            }
        },

        /**
         *  Frontend Version
         *  It should be compiled to a static value while building the frontend.
         *  Please see ./frontend/vite.config.ts, it is defined via vite.js
         * @returns {string}
         */
        frontendVersion() {
            // eslint-disable-next-line no-undef
            return FRONTEND_VERSION;
        },

        /**
         * Are both frontend and backend in the same version?
         * @returns {boolean}
         */
        isFrontendBackendVersionMatched() {
            if (!this.info.version) {
                return true;
            }
            return this.info.version === this.frontendVersion;
        },

    },
    watch: {

        "socketIO.connected"() {
            if (this.socketIO.connected) {
                this.agentStatusList[""] = "online";
            } else {
                this.agentStatusList[""] = "offline";
            }
        },

        completeStackList() {
            const agents = new Set<string>();
            const status = new Set<string>();

            for (const stackData of Object.values(this.completeStackList)) {
                agents.add(stackData.endpoint);
                status.add(StackStatusInfo.get(stackData.status).label);
            }

            this.stackFilter.agents.options = Object.fromEntries(
                [ ...agents ]
                    .map(a => [ this.getAgentName(a), a ])
                    .sort((a1, a2) => {
                        return a1[0].localeCompare(a2[0]);
                    }
                    )
            );

            this.stackFilter.status.options = Object.fromEntries(
                StackStatusInfo.ALL.filter(i => status.has(i.label)).map(i => [ i.label, i.label ])
            );

            this.stackFilter.attributes.options = { imageUpdatesAvailable: "imageUpdatesAvailable" };
        },

        remember() {
            localStorage.remember = (this.remember) ? "1" : "0";
        },

        // Reload the SPA if the server version is changed.
        "info.version"(to, from) {
            if (from && from !== to) {
                window.location.reload();
            }
        },
    },
    created() {
        this.initSocketIO();
    },
    mounted() {
        return;

    },
    methods: {

        getAgentName(endpoint : string) {
            const agent = this.agentList[endpoint] as AgentData;

            if (agent) {
                if (endpoint === "" && agent.name === "") {
                    return "Master";
                } else {
                    return !!agent.name ? agent.name : agent.endpoint;
                }
            } else {
                return endpoint;
            }
        },

        /**
         * Initialize connection to socket server
         * @param bypass Should the check for if we
         * are on a status page be bypassed?
         */
        initSocketIO(bypass = false) {
            // No need to re-init
            if (this.socketIO.initedSocketIO) {
                return;
            }

            this.socketIO.initedSocketIO = true;
            let url : string;
            const env = process.env.NODE_ENV || "production";
            if (env === "development" || localStorage.dev === "dev") {
                url = location.protocol + "//" + location.hostname + ":5001";
            } else {
                url = location.protocol + "//" + location.host;
            }

            let connectingMsgTimeout = setTimeout(() => {
                this.socketIO.connecting = true;
            }, 1500);

            // Served from under the base path, so the client has to ask for it
            // there rather than at the default /socket.io
            socket = io(url, {
                path: socketIOPath(basePathFromURL(document.baseURI)),
            });

            // Handling events from agents
            let agentSocket = new AgentSocket();
            socket.on("agent", (eventName : unknown, ...args : unknown[]) => {
                agentSocket.call(eventName, ...args);
            });

            socket.on("connect", () => {
                console.log("Connected to the socket server");
                hasConnected = true;

                clearTimeout(connectingMsgTimeout);
                this.socketIO.connecting = false;

                this.socketIO.connectCount++;
                this.socketIO.connected = true;
                this.socketIO.showReverseProxyGuide = false;
                const token = this.storage().token;

                if (token) {
                    if (token !== "autoLogin") {
                        console.log("Logging in by token");
                        this.loginByToken(token);
                    } else {
                        // Timeout if it is not actually auto login
                        setTimeout(() => {
                            if (! this.loggedIn) {
                                this.allowLoginDialog = true;
                                this.storage().removeItem("token");
                            }
                        }, 5000);
                    }
                } else {
                    this.allowLoginDialog = true;
                }

                this.socketIO.firstConnect = false;
            });

            socket.on("disconnect", () => {
                console.log("disconnect");
                this.socketIO.connectionErrorMsg = `${this.$t("Lost connection to the socket server. Reconnecting...")}`;
                this.socketIO.connected = false;
            });

            socket.on("connect_error", (err) => {
                console.error(`Failed to connect to the backend. Socket.io connect_error: ${err.message}`);
                this.socketIO.connectionErrorMsg = `${this.$t("Cannot connect to the socket server.")} [${err}] ${this.$t("reconnecting...")}`;
                this.socketIO.showReverseProxyGuide = true;
                this.socketIO.connected = false;
                this.socketIO.firstConnect = false;
                this.socketIO.connecting = false;
            });

            // Custom Events

            socket.on("info", (info) => {
                this.info = info;
            });

            socket.on("autoLogin", () => {
                this.loggedIn = true;
                this.storage().token = "autoLogin";
                this.socketIO.token = "autoLogin";
                this.allowLoginDialog = false;
                this.afterLogin();
            });

            socket.on("setup", () => {
                console.log("setup");
                this.$router.push("/setup");
            });

            agentSocket.on("terminalWrite", (terminalName, data) => {
                const terminal = terminalMap.get(terminalName);
                if (!terminal) {
                    //console.error("Terminal not found: " + terminalName);
                    return;
                }
                terminal.write(data);
            });

            // A step of a running operation, sent while no command is
            // writing to the terminal, so the output does not simply stop
            // between the commands an operation is made of
            agentSocket.on("terminalStatus", (terminalName, translationKey, fallbackText) => {
                const terminal = terminalMap.get(terminalName);
                if (!terminal) {
                    return;
                }
                const message = this.$te(translationKey) ? this.$t(translationKey) : fallbackText;
                terminal.write("\r\n" + message + "\r\n");
            });

            // Handle terminal exit events - log for debugging but don't show toast
            // (error toasts are handled through the operation callbacks)
            //
            // The binding is deliberately kept: an operation such as an update
            // runs several commands in a row under one terminal name, so the
            // first command exiting must not stop the output of the ones that
            // follow. It is dropped when the terminal component unmounts
            // (unbindTerminal) instead.
            agentSocket.on("terminalExit", (terminalName, exitCode) => {
                console.debug(`Terminal ${terminalName} exited with code ${exitCode}`);
                terminalMap.get(terminalName)?.exit?.(exitCode);
            });

            agentSocket.on("stackList", (res) => {
                if (res.ok) {
                    if (!res.endpoint) {
                        this.stackList = res.stackList;
                    } else {
                        if (!this.allAgentStackList[res.endpoint]) {
                            this.allAgentStackList[res.endpoint] = {
                                stackList: {},
                            };
                        }
                        this.allAgentStackList[res.endpoint].stackList = res.stackList;
                    }
                }
            });

            // Pushed every few seconds by each endpoint, except agents older
            // than 2.2.0, which have none to send
            agentSocket.on("hostStats", (res) => {
                if (res.ok) {
                    this.hostStatsList[res.endpoint ?? ""] = res.hostStats;
                }
            });

            // Pushed by each endpoint at login and whenever the times move,
            // except agents older than 2.2.0
            agentSocket.on("scheduleStatus", (res) => {
                if (res.ok) {
                    this.scheduleStatusList[res.endpoint ?? ""] = res.scheduleStatus;
                }
            });

            /*socket.on("stackStatusList", (res) => {
                if (res.ok) {
                    for (let stackName in res.stackStatusList) {
                        const stackObj = this.stackList[stackName];
                        if (stackObj) {
                            stackObj.status = res.stackStatusList[stackName];
                        }
                    }
                }
            });*/

            socket.on("agentStatus", (res) => {
                this.agentStatusList[res.endpoint] = res.status;

                if (res.status === "online") {
                    this.connectionGenerations[res.endpoint] = (this.connectionGenerations[res.endpoint] ?? 0) + 1;
                }

                if (res.msg) {
                    this.toastError(res.msg);
                }
            });

            socket.on("agentList", (res) => {
                if (res.ok) {
                    this.agentList = res.agentList;
                }
            });

            socket.on("refresh", () => {
                location.reload();
            });
        },

        /**
         * The storage currently in use
         * @returns Current storage
         */
        storage() : Storage {
            return (this.remember) ? localStorage : sessionStorage;
        },

        getSocket() : Socket {
            return socket;
        },

        emitAgent(endpoint : string, eventName : string, ...args : unknown[]) {
            // Answered here, with a plain message the user can retry from,
            // rather than held by socket.io and sent late
            if (answerIfOffline(args, this.getSocket().connected, hasConnected)) {
                return;
            }
            this.getSocket().emit("agent", endpoint, eventName, ...args);
        },

        /**
         * A time as Dockge's configured time zone writes it, whatever zone
         * this browser is in.
         * @param time An instant: Date, epoch milliseconds or ISO string
         * @param format A dayjs format
         * @returns The formatted time
         */
        formatServerTime(time : Date | number | string | null | undefined, format = "YYYY-MM-DD HH:mm") : string {
            return formatInTimezone(time, this.info.serverTimezone, format);
        },

        /**
         * Get payload of JWT cookie
         * @returns {(object | undefined)} JWT payload
         */
        getJWTPayload() {
            const jwtToken = this.storage().token;

            if (jwtToken && jwtToken !== "autoLogin") {
                return jwtDecode(jwtToken);
            }
            return undefined;
        },

        /**
         * Send request to log user in
         * @param {string} username Username to log in with
         * @param {string} password Password to log in with
         * @param {loginCB} callback Callback to call with result
         * @param {string} token The authenticator or recovery code, when asked for
         * @returns {void}
         */
        login(username : string, password : string, callback, token? : string) {
            this.getSocket().emit("login", {
                username,
                password,
                token,
            }, (res) => {
                if (res.ok) {
                    this.acceptToken(res.token);

                    // Trigger Chrome Save Password
                    history.pushState({}, "");
                }

                callback(res);
            });
        },

        /**
         * Keep the token a sign in returned and carry on as signed in
         * @param {string} token JWT from the server
         * @returns {void}
         */
        acceptToken(token : string) {
            this.storage().token = token;
            this.socketIO.token = token;
            this.loggedIn = true;
            this.username = this.getJWTPayload()?.username;
            this.afterLogin();
        },

        /**
         * Log in using a token
         * @param {string} token Token to log in with
         * @returns {void}
         */
        loginByToken(token : string) {
            socket.emit("loginByToken", token, (res) => {
                this.allowLoginDialog = true;

                if (! res.ok) {
                    this.logout();
                } else {
                    this.loggedIn = true;
                    this.username = this.getJWTPayload()?.username;
                    this.afterLogin();
                }
            });
        },

        /**
         * Log out of the web application
         * @returns {void}
         */
        logout() {
            socket.emit("logout", () => { });
            forgetConsoleTabID();
            this.storage().removeItem("token");
            this.socketIO.token = null;
            this.loggedIn = false;
            this.username = null;
            this.clearData();
        },

        /**
         * @returns {void}
         */
        clearData() {

        },

        afterLogin() {
            this.connectionGenerations[""] = (this.connectionGenerations[""] ?? 0) + 1;
        },

        bindTerminal(endpoint : string, terminalName : string, terminal : TerminalSink) {
            // Load terminal, get terminal screen
            this.emitAgent(endpoint, "terminalJoin", terminalName, (res) => {
                if (res.ok) {
                    terminal.write(res.buffer);
                    terminalMap.set(terminalName, terminal);
                } else {
                    this.toastRes(res);
                }
            });
        },

        unbindTerminal(endpoint : string, terminalName : string) {
            this.emitAgent(endpoint, "terminalLeave", terminalName, (res) => {
                if (!res.ok) {
                    this.toastRes(res);
                }
            });

            terminalMap.delete(terminalName);
        },

    }
});
