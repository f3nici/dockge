/**
 * What an API key may do. Each level includes the ones before it.
 *
 * read: look at stacks, compose files, logs, history and the schedule.
 * operate: also start, stop, restart and update stacks.
 * full: everything the API offers, including pruning and changing the schedule.
 */
export const ACCESS_LEVELS = [ "read", "operate", "full" ] as const;

export type AccessLevel = typeof ACCESS_LEVELS[number];

/**
 * @param value Anything
 * @returns Whether it is one of the levels
 */
export function isAccessLevel(value : unknown) : value is AccessLevel {
    return typeof value === "string" && (ACCESS_LEVELS as readonly string[]).includes(value);
}

/**
 * @param has The level a key has
 * @param needs The level something takes
 * @returns Whether the key may do it
 */
export function allows(has : AccessLevel, needs : AccessLevel) : boolean {
    return ACCESS_LEVELS.indexOf(has) >= ACCESS_LEVELS.indexOf(needs);
}

/** The writes an "operate" key may make, below /api */
const OPERATE_ROUTES = [
    /^\/stacks\/[^/]+\/(update|start|stop|restart|check-updates|auto-update)$/,
    /^\/update-all$/,
    /^\/scheduler\/trigger$/,
];

/**
 * The level a REST request takes. A write that is not listed takes full
 * access, so a new route is closed to the others until it is given a level.
 * @param method The HTTP method
 * @param path The path below /api
 * @returns The level
 */
export function restAccess(method : string, path : string) : AccessLevel {
    if (method === "GET" || method === "HEAD") {
        return "read";
    }
    const route = path.replace(/\/+$/, "");
    return OPERATE_ROUTES.some((pattern) => pattern.test(route)) ? "operate" : "full";
}
