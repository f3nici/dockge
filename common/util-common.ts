/*
 * Common utilities for backend and frontend
 */

// Init dayjs
import dayjs from "dayjs";
import timezone from "dayjs/plugin/timezone";
import utc from "dayjs/plugin/utc";
import relativeTime from "dayjs/plugin/relativeTime";
import { AutoUpdateDefault, AutoUpdatePolicy } from "./types";

dayjs.extend(utc);
dayjs.extend(timezone);
dayjs.extend(relativeTime);

export interface LooseObject {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any
}

/**
 * Write a time in a given zone, so every browser shows the same clock as the
 * server, whichever zone the browser itself is in.
 * @param time An instant: a Date, epoch milliseconds or an ISO string
 * @param zone An IANA zone, such as Australia/Perth. Without one (an agent
 * that has not said yet) the browser's own zone is used.
 * @param format A dayjs format
 * @returns The formatted time, or "" for a missing or invalid time
 */
export function formatInTimezone(time : Date | number | string | null | undefined, zone : string | undefined, format = "YYYY-MM-DD HH:mm") : string {
    if (time === null || time === undefined || time === "") {
        return "";
    }

    const instant = dayjs(time);
    if (!instant.isValid()) {
        return "";
    }

    if (zone) {
        try {
            return instant.tz(zone).format(format);
        } catch (e) {
            // An unknown zone name: fall through to the browser's own
        }
    }

    return instant.format(format);
}

export interface BaseRes {
    ok: boolean;
    msg?: string;
}

/**
 * Cryptographically strong random bytes.
 *
 * The browser and Node both expose WebCrypto as a global, so there is one
 * implementation for both and nothing to load before the first call. This used
 * to import node:crypto asynchronously, which left the function undefined until
 * that resolved - anything calling genSecret() early enough would have thrown.
 * @param numBytes How many bytes to generate
 * @returns The bytes
 */
function randomBytes(numBytes: number): Uint8Array {
    const bytes = new Uint8Array(numBytes);
    // getRandomValues refuses more than 65536 bytes in one call
    for (let i = 0; i < numBytes; i += 65536) {
        crypto.getRandomValues(bytes.subarray(i, i + Math.min(numBytes - i, 65536)));
    }
    return bytes;
}

export const ALL_ENDPOINTS = "##ALL_DOCKGE_ENDPOINTS##";

export const UNKNOWN = 0;
export const CREATED_FILE = 1;
export const CREATED_STACK = 2;
export const RUNNING = 3;
export const EXITED = 4;
export const RUNNING_AND_EXITED = 5;
export const UNHEALTHY = 6;

// Stack Status
export class StackStatusInfo {

    private static INFOS_BY_ID = new Map<number, StackStatusInfo>();
    private static DEFAULT = new StackStatusInfo("?", [], "secondary", "secondary");
    static ALL: StackStatusInfo[] = [];

    static {
        this.addInfo(new StackStatusInfo("unhealthy", [ UNHEALTHY ], "danger", "danger"));
        this.addInfo(new StackStatusInfo("active", [ RUNNING ], "primary", "primary"));
        this.addInfo(new StackStatusInfo("partially", [ RUNNING_AND_EXITED ], "info", "info"));
        this.addInfo(new StackStatusInfo("exited", [ EXITED ], "warning", "warning"));
        this.addInfo(new StackStatusInfo("inactive", [ CREATED_FILE, CREATED_STACK ], "dark", "secondary"));
    }

    private static addInfo(info: StackStatusInfo) {
        for (const id of info.statusIds) {
            this.INFOS_BY_ID.set(id, info);
        }
        this.ALL.push(info);
    }

    static get(statusId: number) {
        return this.INFOS_BY_ID.get(statusId) ?? this.DEFAULT;
    }

    constructor(readonly label: string, readonly statusIds: number[], readonly badgeColor: string, readonly textColor: string ) {}
}

export class StackFilter {
    agents = new StackFilterCategory<string>("agent");
    status = new StackFilterCategory<string>("status");
    attributes = new StackFilterCategory<string>("attribute");

    categories = [ this.agents, this.status, this.attributes ];

    isFilterSelected() {
        for (const category of this.categories) {
            if (category.isFilterSelected()) {
                return true;
            }
        }
        return false;
    }

    clear() {
        for (const category of this.categories) {
            category.selected.clear();
        }
    }
}

export class StackFilterCategory<T> {
    options: Record<string, T> = {};
    selected: Set<T> = new Set();

    constructor(readonly label: string) { }

    hasOptions() {
        return Object.keys(this.options).length > 0;
    }

    isFilterSelected() {
        if (this.selected.size === 0) {
            return false;
        }

        for (const ov of Object.values(this.options)) {
            if (this.selected.has(ov)) {
                return true;
            }
        }

        return false;
    }

    toggleSelected(value: T) {
        if (this.selected.has(value)) {
            this.selected.delete(value);
        } else {
            this.selected.add(value);
        }
    }
}

export const isDev = process.env.NODE_ENV === "development";
export const TERMINAL_COLS = 105;
export const TERMINAL_ROWS = 10;
export const PROGRESS_TERMINAL_ROWS = 8;

export const COMBINED_TERMINAL_COLS = 58;
export const COMBINED_TERMINAL_ROWS = 20;

export const ERROR_TYPE_VALIDATION = 1;

export const acceptedComposeFileNames = [
    "compose.yaml",
    "docker-compose.yaml",
    "docker-compose.yml",
    "compose.yml",
];

/**
 * The override files docker compose merges over the main compose file on its
 * own, in the order it looks for them.
 */
export const acceptedComposeOverrideFileNames = [
    "compose.override.yaml",
    "compose.override.yml",
    "docker-compose.override.yaml",
    "docker-compose.override.yml",
];

/** The one written when a stack has no override file yet */
export const DEFAULT_COMPOSE_OVERRIDE_FILE_NAME = "compose.override.yaml";

// Weekly, every Sunday at 04:00.
export const AUTO_UPDATE_DEFAULT_CRON = "0 4 * * 0";

// Stacks that don't set x-dockge.auto-update themselves are left alone by default.
export const AUTO_UPDATE_DEFAULT: AutoUpdateDefault = "none";

/**
 * Decide whether a stack is auto-updated.
 *
 * The stack's own preference (`x-dockge.auto-update` in its compose file) wins;
 * when it is not set, the global default from Settings applies.
 * @param policy The stack preference, or null when the stack does not set one
 * @param defaultBehaviour The global default for stacks without a preference
 */
export function resolveAutoUpdate(policy : AutoUpdatePolicy, defaultBehaviour : AutoUpdateDefault) : boolean {
    if (policy !== null && policy !== undefined) {
        return policy;
    }
    return defaultBehaviour === "update";
}

/**
 * Generate a decimal integer number from a string
 * @param str Input
 * @param length Default is 10 which means 0 - 9
 */
export function intHash(str : string, length = 10) : number {
    // A simple hashing function (you can use more complex hash functions if needed)
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash += str.charCodeAt(i);
    }
    // Normalize the hash to the range [0, 10]
    return (hash % length + length) % length; // Ensure the result is non-negative
}

/**
 * Delays for specified number of seconds
 * @param ms Number of milliseconds to sleep for
 */
export function sleep(ms: number) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

export function isRecord(obj: unknown): obj is Record<string, unknown> {
    return typeof obj === "object" && obj !== null;
}

export function getNested<T>(
    obj: unknown,
    keys: string[]
): T | undefined {
    let current = obj;
    for (const key of keys) {
        if (!isRecord(current) || !(key in current)) {
            return undefined;
        }
        current = current[key];
    }
    return current as T;
}

/**
 * Generate a random alphanumeric string of fixed length
 * @param length Length of string to generate
 * @returns string
 */
export function genSecret(length = 64) {
    let secret = "";
    const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
    const charsLength = chars.length;
    for ( let i = 0; i < length; i++ ) {
        secret += chars.charAt(getCryptoRandomInt(0, charsLength - 1));
    }
    return secret;
}

/**
 * Get a random integer suitable for use in cryptography between upper
 * and lower bounds.
 * @param min Minimum value of integer
 * @param max Maximum value of integer
 * @returns Cryptographically suitable random integer
 */
export function getCryptoRandomInt(min: number, max: number):number {
    // synchronous version of: https://github.com/joepie91/node-random-number-csprng

    const range = max - min;
    if (range >= Math.pow(2, 32)) {
        console.log("Warning! Range is too large.");
    }

    let tmpRange = range;
    let bitsNeeded = 0;
    let bytesNeeded = 0;
    let mask = 1;

    while (tmpRange > 0) {
        if (bitsNeeded % 8 === 0) {
            bytesNeeded += 1;
        }
        bitsNeeded += 1;
        mask = mask << 1 | 1;
        tmpRange = tmpRange >>> 1;
    }

    const bytes = randomBytes(bytesNeeded);
    let randomValue = 0;

    for (let i = 0; i < bytesNeeded; i++) {
        randomValue |= bytes[i] << 8 * i;
    }

    randomValue = randomValue & mask;

    if (randomValue <= range) {
        return min + randomValue;
    } else {
        return getCryptoRandomInt(min, max);
    }
}

export function getComposeTerminalName(endpoint : string, stack : string) {
    return "compose-" + endpoint + "-" + stack;
}

export function getCombinedTerminalName(endpoint : string, stack : string) {
    return "combined-" + endpoint + "-" + stack;
}

export function getContainerTerminalName(endpoint : string, stackName : string, container : string, shell: string, index : number) {
    return "container-terminal-" + endpoint + "-" + stackName + "-" + container + "-" + shell + "-" + index;
}

export function getContainerLogName(endpoint : string, stackName : string, container : string, index : number) {
    // The stack name has to be part of this: terminals are looked up by name, so
    // without it two stacks that both have a service called "app" would share one
    // log terminal and show each other's output.
    return "container-log-" + endpoint + "-" + stackName + "-" + container + "-" + index;
}

/**
 * The console of one browser tab. Each tab has its own, so two tabs do not
 * type into, or resize, the same shell.
 * @param endpoint The agent the console runs on
 * @param tabID An id the tab picked for itself
 * @returns {string} The terminal name
 */
export function getConsoleTerminalName(endpoint : string, tabID : string) {
    return "console-" + endpoint + "-" + tabID;
}

/**
 * Whether a client may name a console this. Anything getConsoleTerminalName()
 * can produce, and nothing that could pass for another kind of terminal.
 * @param name The name the client asked for
 * @returns {boolean} Whether it is a console name
 */
export function isConsoleTerminalName(name : unknown) : name is string {
    return typeof name === "string" && /^console-[\w.:[\]-]{1,300}$/.test(name);
}

export function getAgentMaintenanceTerminalName(endpoint : string) {
    return "agent-maintenance-" + endpoint;
}

/**
 * What a stack name may be made of. Also what docker compose accepts as a
 * project name, which it takes from the stack's directory name.
 */
export const STACK_NAME_PATTERN = /^[a-z0-9_-]+$/;

/**
 * Turn a directory name into a valid stack name, the same way docker compose
 * turns it into a project name: lowercased, anything outside [a-z0-9_-]
 * dropped, and any leading "-" or "_" trimmed. Keeping to compose's rules means
 * a stack that is already running keeps the same project, and so the same
 * containers, under its new name.
 * @param name A directory name
 * @returns The stack name, which is empty when nothing valid is left
 */
export function normalizeStackName(name : string) : string {
    return name.toLowerCase().replace(/[^a-z0-9_-]/g, "").replace(/^[-_]+/, "");
}

/**
 * A ports: entry in the short "[host_ip:]published:target[/protocol]" form.
 *
 * Compose also takes a bare number (`- 3000`) and the long syntax
 * (`- { target: 80, published: 8080 }`), which would otherwise have no
 * .split() and break the container card.
 * @param input An entry of a service's ports:
 * @returns The entry as a short-syntax string
 */
export function dockerPortString(input : unknown) : string {
    if (typeof input === "string") {
        return input;
    }
    if (typeof input === "number") {
        return String(input);
    }
    if (input && typeof input === "object") {
        const entry = input as Record<string, unknown>;
        const target = entry.target;
        if (target === undefined || target === null || target === "") {
            return "";
        }
        let short = String(target);
        if (entry.published !== undefined && entry.published !== null && entry.published !== "") {
            short = String(entry.published) + ":" + short;
            if (typeof entry.host_ip === "string" && entry.host_ip !== "") {
                short = entry.host_ip + ":" + short;
            }
        }
        if (typeof entry.protocol === "string" && entry.protocol !== "") {
            short += "/" + entry.protocol;
        }
        return short;
    }
    return "";
}

/**
 * Possible Inputs:
 * ports:
 *   - "3000"
 *   - "3000-3005"
 *   - "8000:8000"
 *   - "9090-9091:8080-8081"
 *   - "49100:22"
 *   - "8000-9000:80"
 *   - "127.0.0.1:8001:8001"
 *   - "127.0.0.1:5000-5010:5000-5010"
 *   - "6060:6060/udp"
 * @param input
 * @param hostname
 */
export function parseDockerPort(input : unknown, hostname : string) {
    let port;
    let display;

    const parts = dockerPortString(input).split("/");
    const part1 = parts[0];
    let protocol = parts[1] || "tcp";

    // Split the last ":"
    const lastColon = part1.lastIndexOf(":");

    if (lastColon === -1) {
        // No colon, so it's just a port or port range
        // Check if it's a port range
        const dash = part1.indexOf("-");
        if (dash === -1) {
            // No dash, so it's just a port
            port = part1;
        } else {
            // Has dash, so it's a port range, use the first port
            port = part1.substring(0, dash);
        }

        display = part1;

    } else {
        // Has colon, so it's a port mapping
        let hostPart = part1.substring(0, lastColon);
        display = hostPart;

        // Check if it's a port range
        const dash = part1.indexOf("-");

        if (dash !== -1) {
            // Has dash, so it's a port range, use the first port
            hostPart = part1.substring(0, dash);
        }

        // Check if it has a ip (ip:port)
        const colon = hostPart.indexOf(":");

        if (colon !== -1) {
            // Has colon, so it's a ip:port
            hostname = hostPart.substring(0, colon);
            port = hostPart.substring(colon + 1);
        } else {
            // No colon, so it's just a port
            port = hostPart;
        }
    }

    let portInt = parseInt(port);

    if (portInt == 443) {
        protocol = "https";
    } else if (protocol === "tcp") {
        protocol = "http";
    }

    const url = protocol + "://" + hostname + ":" + portInt;

    // The whole host port range, when there is one: the url above can only
    // point at the first port of it
    const portDisplay = display.substring(display.lastIndexOf(":") + 1);

    return {
        url,
        display: display,
        // The full address, scheme included, for showing next to the service
        fullDisplay: portDisplay.includes("-") ? protocol + "://" + hostname + ":" + portDisplay : url,
    };
}

const BYTE_UNITS = [ "B", "KiB", "MiB", "GiB", "TiB", "PiB" ];

/**
 * Format a size the way `docker stats` does, such as "1.944GiB", so the usage
 * of a host reads the same as that of its containers.
 * @param bytes The size in bytes
 * @returns The size in binary units, to four significant digits
 */
export function formatBytes(bytes : number) : string {
    let size = bytes;
    let unit = 0;

    while (size >= 1024 && unit < BYTE_UNITS.length - 1) {
        size /= 1024;
        unit++;
    }

    return Number(size.toPrecision(4)) + BYTE_UNITS[unit];
}

/**
 * Format a percentage the way `docker stats` does, such as "0.50%".
 * @param percent The percentage, where 100 is the whole
 * @returns The percentage to two decimal places
 */
export function formatPercent(percent : number) : string {
    return percent.toFixed(2) + "%";
}
