import { ApiCaller } from "./api-keys";
import { errorStatus } from "./api-views";
import { log } from "./log";
import { AccessLevel, allows } from "./access";

/**
 * The Model Context Protocol, as far as Dockge speaks it: tools, over the
 * stateless Streamable HTTP transport. No sessions, no server-to-client
 * requests and no streaming, so every request gets one JSON answer.
 */

/** Protocol versions understood, newest first */
export const MCP_PROTOCOL_VERSIONS = [ "2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05" ];

/**
 * How long a tool may run before the answer says it is still going. MCP
 * clients give up on a request after about a minute, and a stack update can
 * take far longer than that.
 */
export const MCP_TOOL_WAIT_MS = 55 * 1000;

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

export type JsonObject = Record<string, unknown>;

export interface McpToolAnnotations {
    title? : string;
    readOnlyHint? : boolean;
    destructiveHint? : boolean;
    idempotentHint? : boolean;
    openWorldHint? : boolean;
}

export interface McpTool {
    name : string;
    title : string;
    description : string;
    inputSchema : JsonObject;
    annotations : McpToolAnnotations;

    /** The access an API key needs to use it */
    access : AccessLevel;

    /**
     * Do it.
     * @param args The arguments, checked against nothing yet
     * @returns What to send back as structured content
     */
    run(args : JsonObject) : Promise<JsonObject>;

    /**
     * What to say when it is still running after MCP_TOOL_WAIT_MS. Without
     * it, the tool is waited for however long it takes.
     */
    stillRunning? : (args : JsonObject) => string;
}

export interface McpContext {
    caller : ApiCaller;
    tools : McpTool[];
    serverVersion : string;

    /** How long to wait for a slow tool, for tests */
    waitMs? : number;
}

/** A tool call the client got wrong, reported as a tool error */
export class ToolInputError extends Error {
}

interface JsonRpcResponse {
    jsonrpc : "2.0";
    id : string | number | null;
    result? : unknown;
    error? : {
        code : number,
        message : string,
    };
}

export const MCP_INSTRUCTIONS = "Dockge manages Docker Compose stacks, on this host and on any agents connected to it. " +
    "list_stacks shows every stack and its state; get_stack and get_stack_logs look at one. " +
    "Stacks are named by their folder name. The agent argument picks another host by its endpoint or name; leave it out for this one.";

/**
 * Answer a POST to the MCP endpoint.
 * @param body The parsed request body
 * @param context Who is calling and what tools there are
 * @returns The JSON to send back, or undefined when nothing is owed (a
 * notification, or a batch of only notifications)
 */
export async function handleMcpBody(body : unknown, context : McpContext) : Promise<JsonRpcResponse | JsonRpcResponse[] | undefined> {
    if (Array.isArray(body)) {
        if (body.length === 0) {
            return rpcError(null, INVALID_REQUEST, "Empty batch");
        }
        const answers = await Promise.all(body.map((message) => handleMcpMessage(message, context)));
        const owed = answers.filter((answer) : answer is JsonRpcResponse => answer !== undefined);
        return owed.length > 0 ? owed : undefined;
    }

    return handleMcpMessage(body, context);
}

/**
 * Answer one JSON-RPC message.
 * @param message The message
 * @param context Who is calling and what tools there are
 * @returns The response, or undefined for a notification or a response
 */
export async function handleMcpMessage(message : unknown, context : McpContext) : Promise<JsonRpcResponse | undefined> {
    if (!isObject(message) || message.jsonrpc !== "2.0") {
        return rpcError(null, INVALID_REQUEST, "Not a JSON-RPC 2.0 message");
    }

    const hasId = "id" in message;
    const id = message.id;

    // A response to a request the server never makes, or a notification:
    // nothing to answer either way
    if (typeof message.method !== "string") {
        return hasId && !("result" in message || "error" in message) ? rpcError(validId(id), INVALID_REQUEST, "No method") : undefined;
    }

    if (!hasId) {
        return undefined;
    }

    if (typeof id !== "string" && typeof id !== "number") {
        return rpcError(null, INVALID_REQUEST, "The id must be a string or a number");
    }

    const params = isObject(message.params) ? message.params : {};

    switch (message.method) {
        case "initialize":
            return rpcResult(id, {
                protocolVersion: negotiateVersion(params.protocolVersion),
                capabilities: {
                    tools: {
                        listChanged: false,
                    },
                },
                serverInfo: {
                    name: "dockge",
                    title: "Dockge",
                    version: context.serverVersion,
                },
                instructions: MCP_INSTRUCTIONS,
            });

        case "ping":
            return rpcResult(id, {});

        case "tools/list":
            return rpcResult(id, {
                tools: usableTools(context).map((tool) => ({
                    name: tool.name,
                    title: tool.title,
                    description: tool.description,
                    inputSchema: tool.inputSchema,
                    annotations: tool.annotations,
                })),
            });

        case "tools/call":
            return callTool(id, params, context);

        default:
            return rpcError(id, METHOD_NOT_FOUND, `Method not found: ${message.method}`);
    }
}

/**
 * Pick the protocol version to speak.
 * @param requested The version the client asked for
 * @returns It when it is understood, otherwise the newest one
 */
export function negotiateVersion(requested : unknown) : string {
    if (typeof requested === "string" && MCP_PROTOCOL_VERSIONS.includes(requested)) {
        return requested;
    }
    return MCP_PROTOCOL_VERSIONS[0];
}

/**
 * The tools a caller may see.
 * @param context Who is calling and what tools there are
 */
function usableTools(context : McpContext) : McpTool[] {
    return context.tools.filter((tool) => allows(context.caller.access, tool.access));
}

/**
 * Run a tool.
 * @param id The request's id
 * @param params The request's params
 * @param context Who is calling and what tools there are
 */
async function callTool(id : string | number, params : JsonObject, context : McpContext) : Promise<JsonRpcResponse> {
    if (typeof params.name !== "string") {
        return rpcError(id, INVALID_PARAMS, "params.name must be a tool name");
    }

    const tool = context.tools.find((t) => t.name === params.name);
    if (!tool) {
        return rpcError(id, INVALID_PARAMS, `Unknown tool: ${params.name}`);
    }

    if (params.arguments !== undefined && !isObject(params.arguments)) {
        return rpcError(id, INVALID_PARAMS, "params.arguments must be an object");
    }
    const args = (params.arguments ?? {}) as JsonObject;

    if (!allows(context.caller.access, tool.access)) {
        return rpcResult(id, toolError(`${tool.name} needs an API key with "${tool.access}" access; this one has "${context.caller.access}"`));
    }

    log.info("mcp", `${context.caller.name} called ${tool.name}${typeof args.name === "string" ? " on " + args.name : ""}`);

    try {
        const outcome = await finishOrWait(tool, args, context.waitMs ?? MCP_TOOL_WAIT_MS);

        if (outcome === undefined) {
            return rpcResult(id, toolResult({
                done: false,
                message: tool.stillRunning?.(args) ?? `${tool.name} is still running`,
            }));
        }

        return rpcResult(id, toolResult(outcome));
    } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (!(e instanceof ToolInputError) && errorStatus(e) >= 500) {
            log.warn("mcp", `${tool.name} failed: ${message}`);
        }
        return rpcResult(id, toolError(message));
    }
}

/**
 * Run a tool, waiting at most so long when it can say it is still running.
 * @param tool The tool
 * @param args Its arguments
 * @param waitMs How long to wait
 * @returns What it sent back, or undefined when it is still running
 */
async function finishOrWait(tool : McpTool, args : JsonObject, waitMs : number) : Promise<JsonObject | undefined> {
    const run = tool.run(args);

    if (!tool.stillRunning) {
        return run;
    }

    let timer : NodeJS.Timeout | undefined;
    const wait = new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), waitMs);
    });

    try {
        const outcome = await Promise.race([ run, wait ]);
        if (outcome === undefined) {
            // Left to finish on its own; nobody is waiting for the result
            run.then(
                () => log.info("mcp", `${tool.name} finished after the client stopped waiting`),
                (e) => log.warn("mcp", `${tool.name} failed after the client stopped waiting: ${e instanceof Error ? e.message : e}`),
            );
        }
        return outcome;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * A tool's result, as text for the model and as structured content.
 * @param data What the tool sends back
 */
function toolResult(data : JsonObject) {
    return {
        content: [
            {
                type: "text",
                text: typeof data.message === "string" && Object.keys(data).length === 1 ? data.message : JSON.stringify(data, null, 2),
            },
        ],
        structuredContent: data,
        isError: false,
    };
}

/**
 * A tool's failure, which the model gets to read.
 * @param message What went wrong
 */
function toolError(message : string) {
    return {
        content: [
            {
                type: "text",
                text: message,
            },
        ],
        isError: true,
    };
}

/**
 * The body of a JSON-RPC parse error, for a body that is not JSON.
 */
export function parseErrorBody() : JsonRpcResponse {
    return rpcError(null, PARSE_ERROR, "Parse error");
}

/**
 * @param id The request's id
 * @param result Its result
 */
function rpcResult(id : string | number, result : unknown) : JsonRpcResponse {
    return {
        jsonrpc: "2.0",
        id,
        result,
    };
}

/**
 * @param id The request's id, or null when it could not be read
 * @param code The error code
 * @param message What went wrong
 */
function rpcError(id : string | number | null, code : number, message : string) : JsonRpcResponse {
    return {
        jsonrpc: "2.0",
        id,
        error: {
            code,
            message,
        },
    };
}

/**
 * @param id A message's id
 * @returns It when it is a valid id, otherwise null
 */
function validId(id : unknown) : string | number | null {
    return typeof id === "string" || typeof id === "number" ? id : null;
}

/**
 * @param value Anything
 * @returns Whether it is a plain object
 */
function isObject(value : unknown) : value is JsonObject {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Reading arguments

/**
 * @param args The arguments
 * @param key Which one
 * @returns It, which has to be a non-empty string
 */
export function requiredString(args : JsonObject, key : string) : string {
    const value = args[key];
    if (typeof value !== "string" || value === "") {
        throw new ToolInputError(`${key} is required and must be a string`);
    }
    return value;
}

/**
 * @param args The arguments
 * @param key Which one
 * @returns It, or undefined when it is left out
 */
export function optionalString(args : JsonObject, key : string) : string | undefined {
    const value = args[key];
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== "string") {
        throw new ToolInputError(`${key} must be a string`);
    }
    return value;
}

/**
 * @param args The arguments
 * @param key Which one
 * @returns It, or undefined when it is left out
 */
export function optionalBoolean(args : JsonObject, key : string) : boolean | undefined {
    const value = args[key];
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== "boolean") {
        throw new ToolInputError(`${key} must be true or false`);
    }
    return value;
}

/**
 * @param args The arguments
 * @param key Which one
 * @param min The smallest it may be
 * @param max The largest it may be
 * @returns It, or undefined when it is left out
 */
export function optionalInteger(args : JsonObject, key : string, min : number, max : number) : number | undefined {
    const value = args[key];
    if (value === undefined || value === null) {
        return undefined;
    }
    if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
        throw new ToolInputError(`${key} must be a whole number from ${min} to ${max}`);
    }
    return value;
}
