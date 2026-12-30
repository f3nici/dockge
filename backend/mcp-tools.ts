import { DockgeServer } from "./dockge-server";
import { JsonObject, McpTool, optionalBoolean, optionalInteger, optionalString, requiredString } from "./mcp";
import { MAX_LOG_TAIL } from "./stack";
import {
    checkStackUpdates,
    endpointOf,
    listAgents,
    listStacks,
    runStackAction,
    schedulerStatus,
    stackCompose,
    stackLogs,
    stackStatus,
    StackAction,
    updateHistory,
    updateStack,
} from "./stack-operations";
import { UpdateHistoryFilter } from "../common/types";

/**
 * The tools the MCP server offers. They do what the REST API does, through
 * the same functions, and nothing that deletes: no removing stacks, no
 * pruning, no taking stacks down.
 */

const DEFAULT_LOG_TAIL = 200;

const AGENT_PROPERTY = {
    type: "string",
    description: "The agent to act on, by its endpoint (host:port) or name. Leave it out for this Dockge host.",
};

const STACK_PROPERTIES = {
    name: {
        type: "string",
        description: "The stack's name, which is its folder name",
    },
    agent: AGENT_PROPERTY,
};

const STACK_INPUT = {
    type: "object",
    properties: STACK_PROPERTIES,
    required: [ "name" ],
    additionalProperties: false,
};

/**
 * @param args A tool's arguments
 * @returns The endpoint its agent argument names, "" for this host
 */
async function endpointArg(args : JsonObject) : Promise<string> {
    return await endpointOf(optionalString(args, "agent")) ?? "";
}

/**
 * Every tool, for a server.
 * @param server The server
 */
export function mcpTools(server : DockgeServer) : McpTool[] {
    const actionTool = (action : StackAction, title : string, description : string, destructive : boolean) : McpTool => ({
        name: `${action}_stack`,
        title,
        description,
        inputSchema: STACK_INPUT,
        annotations: {
            title,
            readOnlyHint: false,
            destructiveHint: destructive,
            idempotentHint: action !== "restart",
            openWorldHint: false,
        },
        access: "operate",
        async run(args) {
            const name = requiredString(args, "name");
            const endpoint = await endpointArg(args);
            return {
                done: true,
                message: await runStackAction(server, name, action, endpoint),
            };
        },
        stillRunning: (args) => `${title} is still running for '${args.name}'. Call get_stack in a minute to see where it is.`,
    });

    return [
        {
            name: "list_agents",
            title: "List Dockge hosts",
            description: "List this Dockge host and the agents connected to it, with whether each is connected and the Dockge version it runs.",
            inputSchema: {
                type: "object",
                properties: {},
                additionalProperties: false,
            },
            annotations: {
                title: "List Dockge hosts",
                readOnlyHint: true,
                openWorldHint: false,
            },
            access: "read",
            async run() {
                return {
                    agents: await listAgents(server, true),
                };
            },
        },
        {
            name: "list_stacks",
            title: "List stacks",
            description: "List the Compose stacks, with each one's state (running, exited, partially running), its services and whether image updates are waiting. Covers every host unless agent is given.",
            inputSchema: {
                type: "object",
                properties: {
                    agent: {
                        ...AGENT_PROPERTY,
                        description: "Only this agent, by its endpoint or name; \"\" for this host only. Leave it out for every host.",
                    },
                },
                additionalProperties: false,
            },
            annotations: {
                title: "List stacks",
                readOnlyHint: true,
                openWorldHint: false,
            },
            access: "read",
            async run(args) {
                const result = await listStacks(server, await endpointOf(optionalString(args, "agent")));
                return {
                    ...result,
                };
            },
        },
        {
            name: "get_stack",
            title: "Get a stack's status",
            description: "One stack's current state, freshly read, with each service's container state, health, image and ports.",
            inputSchema: STACK_INPUT,
            annotations: {
                title: "Get a stack's status",
                readOnlyHint: true,
                openWorldHint: false,
            },
            access: "read",
            async run(args) {
                const name = requiredString(args, "name");
                return {
                    stack: await stackStatus(server, name, await endpointArg(args)),
                };
            },
        },
        {
            name: "get_stack_logs",
            title: "Read a stack's logs",
            description: `Recent log lines of a stack's containers, oldest first, prefixed with the service name unless service is given. At most ${MAX_LOG_TAIL} lines per container and 256 KB in all.`,
            inputSchema: {
                type: "object",
                properties: {
                    ...STACK_PROPERTIES,
                    service: {
                        type: "string",
                        description: "Only this service's logs",
                    },
                    tail: {
                        type: "integer",
                        minimum: 1,
                        maximum: MAX_LOG_TAIL,
                        description: `How many lines per container, ${DEFAULT_LOG_TAIL} if left out`,
                    },
                    since: {
                        type: "string",
                        description: "Only lines since then: a duration such as 30m or 2h, or a timestamp such as 2026-01-31T09:00:00",
                    },
                    timestamps: {
                        type: "boolean",
                        description: "Put each line's time in front of it",
                    },
                },
                required: [ "name" ],
                additionalProperties: false,
            },
            annotations: {
                title: "Read a stack's logs",
                readOnlyHint: true,
                openWorldHint: false,
            },
            access: "read",
            async run(args) {
                const name = requiredString(args, "name");
                const endpoint = await endpointArg(args);
                const result = await stackLogs(server, name, endpoint, {
                    service: optionalString(args, "service"),
                    tail: optionalInteger(args, "tail", 1, MAX_LOG_TAIL) ?? DEFAULT_LOG_TAIL,
                    since: optionalString(args, "since"),
                    timestamps: optionalBoolean(args, "timestamps") ?? false,
                });
                return {
                    ...result,
                };
            },
        },
        {
            name: "get_stack_compose",
            title: "Read a stack's compose file",
            description: "A stack's compose.yaml as it is on disk. Its .env file is not included, since that is where secrets are kept.",
            inputSchema: STACK_INPUT,
            annotations: {
                title: "Read a stack's compose file",
                readOnlyHint: true,
                openWorldHint: false,
            },
            access: "read",
            async run(args) {
                const name = requiredString(args, "name");
                return {
                    composeYAML: await stackCompose(server, name, await endpointArg(args)),
                };
            },
        },
        actionTool("start", "Start a stack", "Start a stack: docker compose up -d. Only stacks Dockge manages.", false),
        actionTool("stop", "Stop a stack", "Stop a stack's containers without removing them: docker compose stop. Only stacks Dockge manages.", true),
        actionTool("restart", "Restart a stack", "Restart a stack's containers: docker compose restart. Only stacks Dockge manages.", false),
        {
            name: "update_stack",
            title: "Update a stack",
            description: "Pull a stack's images and recreate the containers whose image changed, as the Update button does. Recorded in the update history. Only stacks Dockge manages.",
            inputSchema: {
                type: "object",
                properties: {
                    ...STACK_PROPERTIES,
                    prune: {
                        type: "boolean",
                        description: "Remove dangling images afterwards",
                    },
                },
                required: [ "name" ],
                additionalProperties: false,
            },
            annotations: {
                title: "Update a stack",
                readOnlyHint: false,
                destructiveHint: true,
                idempotentHint: true,
                openWorldHint: true,
            },
            access: "operate",
            async run(args) {
                const name = requiredString(args, "name");
                const prune = optionalBoolean(args, "prune") ?? false;
                const endpoint = await endpointArg(args);
                return {
                    done: true,
                    message: await updateStack(server, name, endpoint, prune, false),
                };
            },
            stillRunning: (args) => `The update of '${args.name}' is still running. Call get_update_history or get_stack in a few minutes to see how it went.`,
        },
        {
            name: "check_stack_updates",
            title: "Check a stack for image updates",
            description: "Ask the image registries whether newer versions of a stack's images are out. Changes nothing; update_stack pulls them.",
            inputSchema: STACK_INPUT,
            annotations: {
                title: "Check a stack for image updates",
                readOnlyHint: true,
                openWorldHint: true,
            },
            access: "read",
            async run(args) {
                const name = requiredString(args, "name");
                return {
                    imageUpdatesAvailable: await checkStackUpdates(server, name, await endpointArg(args)),
                };
            },
        },
        {
            name: "get_update_history",
            title: "Read the update history",
            description: "Past stack updates, newest first: which stack, when, what started it, whether it worked, and the image versions before and after.",
            inputSchema: {
                type: "object",
                properties: {
                    agent: {
                        ...AGENT_PROPERTY,
                        description: "Only this agent, by its endpoint or name; \"\" for this host only. Leave it out for every host.",
                    },
                    stack: {
                        type: "string",
                        description: "Only this stack",
                    },
                    success: {
                        type: "boolean",
                        description: "Only updates that worked (true) or failed (false)",
                    },
                    limit: {
                        type: "integer",
                        minimum: 1,
                        maximum: 100,
                        description: "How many entries, 20 if left out",
                    },
                },
                additionalProperties: false,
            },
            annotations: {
                title: "Read the update history",
                readOnlyHint: true,
                openWorldHint: false,
            },
            access: "read",
            async run(args) {
                const filter : UpdateHistoryFilter = {
                    limit: optionalInteger(args, "limit", 1, 100) ?? 20,
                };
                const stack = optionalString(args, "stack");
                if (stack) {
                    filter.stackName = stack;
                }
                const success = optionalBoolean(args, "success");
                if (success !== undefined) {
                    filter.success = success;
                }
                return {
                    ...await updateHistory(server, await endpointOf(optionalString(args, "agent")), filter),
                };
            },
        },
        {
            name: "get_scheduler",
            title: "Read the auto update schedule",
            description: "Whether auto update is on, when it and the image check run next, and whether a run is going now.",
            inputSchema: {
                type: "object",
                properties: {},
                additionalProperties: false,
            },
            annotations: {
                title: "Read the auto update schedule",
                readOnlyHint: true,
                openWorldHint: false,
            },
            access: "read",
            async run() {
                return {
                    ...await schedulerStatus(server),
                };
            },
        },
    ];
}
