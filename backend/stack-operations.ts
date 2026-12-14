import semver from "semver";
import { DockgeServer } from "./dockge-server";
import { Stack } from "./stack";
import { Agent } from "./models/agent";
import { Settings } from "./settings";
import { AutoUpdateManager } from "./auto-update";
import { AgentManager } from "./agent-manager";
import { log } from "./log";
import { collectHistory, historySources, UpdateHistory } from "./update-history";
import { ApiError, ApiStack, resolveEndpoint, stackView } from "./api-views";
import { ALL_ENDPOINTS, AUTO_UPDATE_DEFAULT_CRON, isDev, LooseObject } from "../common/util-common";
import { AutoUpdateDefault, ServiceData, SimpleStackData, UpdateHistoryFilter } from "../common/types";

/**
 * What the REST API and the MCP server do to stacks, on this instance and on
 * its agents. Both call these, so the two behave the same way; each only
 * turns its own requests into arguments and the results into its own answers.
 */

/**
 * The first Dockge version an agent has to run for the REST API to act on it:
 * the one that answers getStackList, and that keeps an API connection out of
 * the stack logs it would otherwise stream to it for good.
 */
export const MIN_AGENT_VERSION_API = "2.2.0";

/** The first Dockge version an agent has to run to hand over its logs */
export const MIN_AGENT_VERSION_LOGS = "2.3.0";

/** How long the API waits for an agent to come online */
const AGENT_READY_TIMEOUT = 10 * 1000;

/**
 * How long listing the agents waits for their connections to come up. Short:
 * Home Assistant gives GET /api/agents 10 seconds in all, and an agent that is
 * offline never comes up.
 */
const AGENT_LIST_WAIT = 3 * 1000;

/** How long an agent gets to answer a question */
export const AGENT_QUERY_TIMEOUT = 20 * 1000;

/** How long an agent gets to start, stop or restart a stack */
export const AGENT_ACTION_TIMEOUT = 10 * 60 * 1000;

/** How long an agent gets to update a stack: pulls can be slow */
export const AGENT_UPDATE_TIMEOUT = 30 * 60 * 1000;

/** How long an agent gets for an "Update all" of its own */
export const AGENT_UPDATE_ALL_TIMEOUT = 60 * 60 * 1000;

/** How often the image update check runs, see DockgeServer.serve() */
const IMAGE_CHECK_INTERVAL_HOURS = 3;

export type StackAction = "start" | "stop" | "restart";

/**
 * The instance a request is about.
 * @param requested An agent's endpoint or name, "" for this instance, or
 * undefined when the request does not say
 * @returns The endpoint ("" for this instance), or undefined when the request
 * does not say
 */
export async function endpointOf(requested : unknown) : Promise<string | undefined> {
    if (requested === undefined || requested === null) {
        return undefined;
    }

    if (typeof requested !== "string") {
        throw new ApiError(400, "endpoint must be given once, as a string");
    }

    const endpoint = resolveEndpoint(requested, await agentNames());

    if (endpoint === undefined) {
        throw new ApiError(404, `There is no agent "${requested}"`);
    }

    return endpoint;
}

/**
 * Every instance's endpoint and name: this one as "", then the agents.
 */
export async function agentNames() : Promise<{ endpoint : string, name : string }[]> {
    const list = await Agent.getAgentList();
    const agents = Object.values(list).map((agent) => ({
        endpoint: agent.endpoint,
        name: agent.name ?? "",
    }));

    if (!agents.some((agent) => agent.endpoint === "")) {
        agents.unshift({
            endpoint: "",
            name: "",
        });
    }

    return agents;
}

/**
 * Every instance's endpoint, this one first.
 */
export async function allEndpoints() : Promise<string[]> {
    return [ "", ...(await agentNames()).map((agent) => agent.endpoint).filter((endpoint) => endpoint !== "") ];
}

/**
 * The instances, as GET /api/agents sends them.
 * @param server The server
 * @param withStatus Whether to say if each is connected
 */
export async function listAgents(server : DockgeServer, withStatus : boolean) : Promise<LooseObject[]> {
    const manager = await server.getApiAgentManager();
    const list = await Agent.getAgentList();
    const master = Object.values(list).find((agent) => agent.endpoint === "");

    // The first request opens the connections. Until they are up, every agent
    // reads as offline with no version, so that first answer waits a moment
    // for them.
    const remaining = AGENT_LIST_WAIT - (Date.now() - manager.firstConnectTime.valueOf());
    if (remaining > 0) {
        await Promise.all(Object.values(list)
            .filter((agent) => agent.endpoint !== "" && !manager.isReady(agent.endpoint))
            .map((agent) => manager.waitUntilReady(agent.endpoint, remaining)));
    }

    const agents : LooseObject[] = [{
        endpoint: "",
        name: master?.name || "master",
        url: "",
        version: server.packageJSON.version ?? null,
        ...(withStatus ? { connected: true } : {}),
    }];

    for (const agent of Object.values(list)) {
        if (agent.endpoint === "") {
            continue;
        }
        agents.push({
            endpoint: agent.endpoint,
            name: agent.name || agent.endpoint,
            url: agent.url,
            version: manager.getAgentVersion(agent.endpoint) ?? null,
            ...(withStatus ? { connected: manager.isReady(agent.endpoint) } : {}),
        });
    }

    return agents;
}

/**
 * The stacks of one instance, or of all of them.
 * @param server The server
 * @param endpoint The instance, or undefined for all of them
 * @returns The stacks, sorted, and the instances that could not be reached
 */
export async function listStacks(server : DockgeServer, endpoint : string | undefined) : Promise<{ stacks : ApiStack[], unreachable : string[] }> {
    const defaultBehaviour = await AutoUpdateManager.getDefaultBehaviour();
    const endpoints = endpoint === undefined ? await allEndpoints() : [ endpoint ];

    const stacks : ApiStack[] = [];
    const unreachable : string[] = [];

    await Promise.all(endpoints.map(async (ep) => {
        try {
            stacks.push(...await stacksOf(server, ep, defaultBehaviour));
        } catch (e) {
            log.warn("api", `Could not list the stacks of ${ep || "this instance"}: ${e instanceof Error ? e.message : e}`);
            unreachable.push(ep);
        }
    }));

    stacks.sort((a, b) => a.endpoint.localeCompare(b.endpoint) || a.name.localeCompare(b.name));

    return {
        stacks,
        unreachable,
    };
}

/**
 * The stacks of one instance.
 * @param server The server
 * @param endpoint The instance
 * @param defaultBehaviour What auto update does with stacks that do not say
 */
async function stacksOf(server : DockgeServer, endpoint : string, defaultBehaviour : AutoUpdateDefault) : Promise<ApiStack[]> {
    if (endpoint === "") {
        const stackList = await Stack.getStackList(server, true);
        const stacks : ApiStack[] = [];

        for (const stack of stackList.values()) {
            await stack.loadServicesIfMissing();
            stacks.push(stackView(stack.getSimpleData(""), Object.fromEntries(stack.services), "", defaultBehaviour));
        }

        return stacks;
    }

    const res = await askAgent(server, endpoint, "getStackList", AGENT_QUERY_TIMEOUT);
    const stackList = (res.stackList ?? {}) as Record<string, SimpleStackData & { services? : Record<string, ServiceData> }>;

    return Object.values(stackList).map((stack) => stackView(stack, stack.services, endpoint, defaultBehaviour));
}

/**
 * One stack, with its services, freshly read.
 * @param server The server
 * @param name The stack
 * @param endpoint The instance
 */
export async function stackStatus(server : DockgeServer, name : string, endpoint : string) : Promise<ApiStack> {
    const defaultBehaviour = await AutoUpdateManager.getDefaultBehaviour();

    let data : SimpleStackData & { services? : Record<string, ServiceData> };

    if (endpoint === "") {
        const stack = await Stack.getStack(server, name);
        await stack.updateData();
        data = await stack.getData("");
    } else {
        data = (await askAgent(server, endpoint, "updateStackData", AGENT_QUERY_TIMEOUT, name)).stack;
    }

    return stackView(data, data.services, endpoint, defaultBehaviour);
}

/**
 * Start, stop or restart a stack.
 * @param server The server
 * @param name The stack
 * @param action What to do
 * @param endpoint The instance
 * @returns What was done, in words
 */
export async function runStackAction(server : DockgeServer, name : string, action : StackAction, endpoint : string) : Promise<string> {
    if (endpoint === "") {
        const stack = await managedStack(server, name);
        await stack[action](undefined);
        server.sendStackList(true);
    } else {
        await askAgent(server, endpoint, `${action}Stack`, AGENT_ACTION_TIMEOUT, name);
    }

    const done = {
        start: "started",
        stop: "stopped",
        restart: "restarted",
    }[action];
    return `Stack '${name}' ${done}${endpoint ? " on " + endpoint : ""}`;
}

/**
 * Pull a stack's images and recreate what changed.
 * @param server The server
 * @param name The stack
 * @param endpoint The instance
 * @param prune Prune unused images afterwards
 * @param pruneAll Prune all unused images, not only dangling ones
 * @param trigger What the update history records it as
 * @returns What was done, in words
 */
export async function updateStack(server : DockgeServer, name : string, endpoint : string, prune : boolean, pruneAll : boolean, trigger : "api" = "api") : Promise<string> {
    if (endpoint === "") {
        const stack = await managedStack(server, name);
        const self = await stack.isSelfStack();
        await stack.update(undefined, prune, pruneAll, trigger);
        server.sendStackList(true);
        return self ? `Stack '${stack.name}' pulled; Dockge restarts in a few seconds to finish the update` : `Stack '${stack.name}' updated`;
    }

    await askAgent(server, endpoint, "updateStack", AGENT_UPDATE_TIMEOUT, name, prune, pruneAll);
    return `Stack '${name}' updated on ${endpoint}`;
}

/**
 * Ask the registries whether a stack's images have newer versions.
 * @param server The server
 * @param name The stack
 * @param endpoint The instance
 * @returns Whether any service has an update waiting
 */
export async function checkStackUpdates(server : DockgeServer, name : string, endpoint : string) : Promise<boolean> {
    if (endpoint === "") {
        const stack = await Stack.getStack(server, name);

        // Asked for by hand, so ask the registries rather than reuse what the
        // last check saw
        Stack.forgetRemoteImageDigests();
        await stack.refreshImageUpdateStatus();
        server.sendStackList(true);

        return stack.imageUpdatesAvailable;
    }

    const res = await askAgent(server, endpoint, "checkStackImageUpdates", AGENT_ACTION_TIMEOUT, name);
    return !!res.stack?.imageUpdatesAvailable;
}

/**
 * A stack's recent log lines.
 * @param server The server
 * @param name The stack
 * @param endpoint The instance
 * @param options Which service, how many lines, since when, with times or not
 */
export async function stackLogs(server : DockgeServer, name : string, endpoint : string, options : { service? : string, tail? : number, since? : string, timestamps? : boolean }) : Promise<{ logs : string, truncated : boolean }> {
    if (endpoint === "") {
        const stack = await Stack.getStack(server, name);
        return stack.readLogs(options);
    }

    const manager = await readyAgent(server, endpoint);
    const version = manager.getAgentVersion(endpoint);
    if (version && !isDev && semver.valid(version) && semver.lt(version, MIN_AGENT_VERSION_LOGS)) {
        throw new ApiError(502, `Agent ${endpoint} runs Dockge ${version}; reading logs needs ${MIN_AGENT_VERSION_LOGS} or newer on agents`);
    }

    const res = await askAgent(server, endpoint, "getStackLogs", AGENT_QUERY_TIMEOUT, name, options);
    return {
        logs: typeof res.logs === "string" ? res.logs : "",
        truncated: !!res.truncated,
    };
}

/**
 * A stack's compose file. Its .env is left out: it is where secrets go.
 * @param server The server
 * @param name The stack
 * @param endpoint The instance
 */
export async function stackCompose(server : DockgeServer, name : string, endpoint : string) : Promise<string> {
    if (endpoint === "") {
        const stack = await Stack.getStack(server, name);
        return stack.composeYAML;
    }

    const res = await askAgent(server, endpoint, "getStack", AGENT_QUERY_TIMEOUT, name);
    return typeof res.stack?.composeYAML === "string" ? res.stack.composeYAML : "";
}

/**
 * The update history, across instances or for one.
 * @param server The server
 * @param endpoint The instance, or undefined for all of them
 * @param filter Which entries
 */
export async function updateHistory(server : DockgeServer, endpoint : string | undefined, filter : UpdateHistoryFilter) : Promise<LooseObject> {
    const manager = await server.getApiAgentManager();
    return {
        ...await collectHistory(await historySources(manager, endpoint ?? ALL_ENDPOINTS), filter),
    };
}

/**
 * One entry of the update history.
 * @param server The server
 * @param id The entry
 * @param endpoint The instance
 */
export async function updateHistoryEntry(server : DockgeServer, id : number, endpoint : string) : Promise<LooseObject> {
    if (!Number.isInteger(id)) {
        throw new ApiError(400, "The ID must be an integer");
    }

    if (endpoint === "") {
        const entry = await UpdateHistory.get(id);
        if (!entry) {
            throw new ApiError(404, "Update history entry not found");
        }
        return entry as unknown as LooseObject;
    }

    const res = await askAgent(server, endpoint, "getUpdateHistoryEntry", AGENT_QUERY_TIMEOUT, id);
    return {
        ...res.entry,
        endpoint,
    };
}

/**
 * When auto update and the image check run next, and how auto update is set.
 * @param server The server
 */
export async function schedulerStatus(server : DockgeServer) : Promise<LooseObject> {
    const status = server.getScheduleStatus();
    return {
        enabled: !!(await Settings.get("autoUpdateEnabled")),
        cronExpression: (await Settings.get("autoUpdateCron")) || AUTO_UPDATE_DEFAULT_CRON,
        defaultBehaviour: await AutoUpdateManager.getDefaultBehaviour(),
        pruneAfterUpdate: !!(await Settings.get("autoUpdatePrune")),
        pruneAllAfterUpdate: false,
        nextAutoUpdate: status.nextAutoUpdate,
        nextImageCheck: status.nextImageCheck,
        imageCheckIntervalHours: IMAGE_CHECK_INTERVAL_HOURS,
        timezone: await server.getTimezone(),
        running: server.autoUpdateManager.isRunning(),
    };
}

/**
 * A stack this instance manages, which is the only kind the API acts on.
 * @param server The server
 * @param name The stack
 */
export async function managedStack(server : DockgeServer, name : string) : Promise<Stack> {
    const stack = await Stack.getStack(server, name);

    if (!stack.isManagedByDockge) {
        throw new ApiError(400, `Stack '${name}' is not managed by Dockge`);
    }

    return stack;
}

/**
 * The API's connection to an agent, once it is up and the agent is recent
 * enough to be driven through the API.
 * @param server The server
 * @param endpoint The agent
 */
export async function readyAgent(server : DockgeServer, endpoint : string) : Promise<AgentManager> {
    const manager = await server.getApiAgentManager();

    if (!manager.isReady(endpoint) && !await manager.waitUntilReady(endpoint, AGENT_READY_TIMEOUT)) {
        throw new ApiError(502, `Agent ${endpoint} is not connected`);
    }

    const version = manager.getAgentVersion(endpoint);
    if (version && !isDev && semver.valid(version) && semver.lt(version, MIN_AGENT_VERSION_API)) {
        throw new ApiError(502, `Agent ${endpoint} runs Dockge ${version}; the REST API needs ${MIN_AGENT_VERSION_API} or newer on agents`);
    }

    return manager;
}

/**
 * Ask an agent to do something, and pass on a refusal as an error.
 * @param server The server
 * @param endpoint The agent
 * @param eventName What to ask
 * @param timeoutMs How long to wait for the answer
 * @param args The event's arguments
 * @returns The agent's answer
 */
export async function askAgent(server : DockgeServer, endpoint : string, eventName : string, timeoutMs : number, ...args : unknown[]) : Promise<LooseObject> {
    const manager = await readyAgent(server, endpoint);
    const res = await manager.request(endpoint, eventName, timeoutMs, ...args);

    if (!res.ok) {
        const message = typeof res.msg === "string" ? res.msg : `${eventName} failed on ${endpoint}`;
        throw new ApiError(/not found/i.test(message) ? 404 : 502, message);
    }

    return res;
}

/**
 * Refuse a second run while one is going: the update history and the log are
 * clearer for it, and the two would only queue up behind each other anyway.
 * @param server The server
 */
export function refuseIfRunning(server : DockgeServer) {
    if (server.autoUpdateManager.isRunning()) {
        throw new ApiError(409, "An update run is already going, please try again later");
    }
}
