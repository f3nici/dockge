import { describe, it, expect, vi } from "vitest";

vi.mock("redbean-node", () => ({
    R: {
        knex: vi.fn(),
        getCell: vi.fn(async () => null),
    },
}));

import { handleMcpBody, handleMcpMessage, MCP_PROTOCOL_VERSIONS, McpContext, McpTool, negotiateVersion, requiredString } from "../backend/mcp";
import { mcpForcedByEnv, originAllowed } from "../backend/routers/mcp-router";
import { ApiError } from "../backend/api-views";
import { Request } from "express";

const readTool : McpTool = {
    name: "list_things",
    title: "List things",
    description: "Lists things",
    inputSchema: {
        type: "object",
        properties: {},
    },
    annotations: {
        readOnlyHint: true,
    },
    access: "read",
    async run() {
        return {
            things: [ "a", "b" ],
        };
    },
};

const writeTool : McpTool = {
    name: "start_thing",
    title: "Start a thing",
    description: "Starts a thing",
    inputSchema: {
        type: "object",
        properties: {
            name: {
                type: "string",
            },
        },
        required: [ "name" ],
    },
    annotations: {
        readOnlyHint: false,
    },
    access: "operate",
    async run(args) {
        const name = requiredString(args, "name");
        if (name === "missing") {
            throw new ApiError(404, "Stack 'missing' not found");
        }
        return {
            message: `Started ${name}`,
        };
    },
};

const slowTool : McpTool = {
    ...writeTool,
    name: "update_thing",
    run: () => new Promise((resolve) => setTimeout(() => resolve({
        message: "done",
    }), 200)),
    stillRunning: (args) => `Still updating ${args.name}`,
};

/**
 * @param readOnly Whether the caller's key is read-only
 */
function context(readOnly = false) : McpContext {
    return {
        caller: {
            id: 1,
            name: "test",
            access: readOnly ? "read" : "operate",
        },
        tools: [ readTool, writeTool, slowTool ],
        serverVersion: "2.3.0",
        waitMs: 20,
    };
}

/**
 * @param method The method
 * @param params Its params
 */
function request(method : string, params? : unknown) {
    return {
        jsonrpc: "2.0",
        id: 7,
        method,
        params,
    };
}

describe("MCP protocol", () => {
    it("answers initialize with the version asked for, when it is known", async () => {
        const answer = await handleMcpMessage(request("initialize", {
            protocolVersion: "2025-06-18",
            capabilities: {},
            clientInfo: {
                name: "test",
                version: "1",
            },
        }), context());

        expect(answer?.id).toBe(7);
        expect(answer?.result).toMatchObject({
            protocolVersion: "2025-06-18",
            capabilities: {
                tools: {
                    listChanged: false,
                },
            },
            serverInfo: {
                name: "dockge",
                version: "2.3.0",
            },
        });
    });

    it("offers its newest version for one it does not know", () => {
        expect(negotiateVersion("1999-01-01")).toBe(MCP_PROTOCOL_VERSIONS[0]);
        expect(negotiateVersion(undefined)).toBe(MCP_PROTOCOL_VERSIONS[0]);
    });

    it("sends nothing back for a notification", async () => {
        expect(await handleMcpMessage({
            jsonrpc: "2.0",
            method: "notifications/initialized",
        }, context())).toBeUndefined();
        expect(await handleMcpBody([{
            jsonrpc: "2.0",
            method: "notifications/initialized",
        }], context())).toBeUndefined();
    });

    it("answers ping", async () => {
        expect((await handleMcpMessage(request("ping"), context()))?.result).toEqual({});
    });

    it("refuses what is not JSON-RPC 2.0, and unknown methods", async () => {
        expect((await handleMcpMessage({
            id: 1,
            method: "ping",
        }, context()))?.error?.code).toBe(-32600);
        expect((await handleMcpMessage(request("resources/list"), context()))?.error?.code).toBe(-32601);
    });

    it("lists every tool for a full access key", async () => {
        const answer = await handleMcpMessage(request("tools/list"), context());
        const tools = (answer?.result as { tools : { name : string }[] }).tools;
        expect(tools.map((t) => t.name)).toEqual([ "list_things", "start_thing", "update_thing" ]);
        expect(tools[0]).not.toHaveProperty("run");
        expect(tools[0]).not.toHaveProperty("access");
    });

    it("lists only the read tools for a read-only key, and refuses the others", async () => {
        const list = await handleMcpMessage(request("tools/list"), context(true));
        expect((list?.result as { tools : { name : string }[] }).tools.map((t) => t.name)).toEqual([ "list_things" ]);

        const call = await handleMcpMessage(request("tools/call", {
            name: "start_thing",
            arguments: {
                name: "web",
            },
        }), context(true));
        expect(call?.result).toMatchObject({
            isError: true,
        });
    });

    it("calls a tool and sends its result as text and as structured content", async () => {
        const answer = await handleMcpMessage(request("tools/call", {
            name: "list_things",
        }), context());
        expect(answer?.result).toMatchObject({
            isError: false,
            structuredContent: {
                things: [ "a", "b" ],
            },
        });
        const text = (answer?.result as { content : { text : string }[] }).content[0].text;
        expect(JSON.parse(text)).toEqual({
            things: [ "a", "b" ],
        });
    });

    it("sends a lone message as plain text", async () => {
        const answer = await handleMcpMessage(request("tools/call", {
            name: "start_thing",
            arguments: {
                name: "web",
            },
        }), context());
        expect((answer?.result as { content : { text : string }[] }).content[0].text).toBe("Started web");
    });

    it("reports a failed tool and bad arguments as tool errors", async () => {
        const missing = await handleMcpMessage(request("tools/call", {
            name: "start_thing",
            arguments: {
                name: "missing",
            },
        }), context());
        expect(missing?.result).toMatchObject({
            isError: true,
            content: [{
                type: "text",
                text: "Stack 'missing' not found",
            }],
        });

        const noName = await handleMcpMessage(request("tools/call", {
            name: "start_thing",
            arguments: {},
        }), context());
        expect(noName?.result).toMatchObject({
            isError: true,
        });
    });

    it("refuses an unknown tool as a protocol error", async () => {
        const answer = await handleMcpMessage(request("tools/call", {
            name: "rm_rf",
        }), context());
        expect(answer?.error?.code).toBe(-32602);
    });

    it("says a slow tool is still running rather than keep the client waiting", async () => {
        const answer = await handleMcpMessage(request("tools/call", {
            name: "update_thing",
            arguments: {
                name: "web",
            },
        }), context());
        expect(answer?.result).toMatchObject({
            isError: false,
            structuredContent: {
                done: false,
                message: "Still updating web",
            },
        });
    });

    it("answers a batch, leaving out the notifications", async () => {
        const answer = await handleMcpBody([
            request("ping"),
            {
                jsonrpc: "2.0",
                method: "notifications/initialized",
            },
        ], context());
        expect(Array.isArray(answer)).toBe(true);
        expect(answer).toHaveLength(1);
    });
});

describe("MCP origin check", () => {
    /**
     * @param headers The request's headers
     */
    function req(headers : Record<string, string>) : Request {
        return {
            headers,
        } as unknown as Request;
    }

    it("lets through requests that are not from a browser", () => {
        expect(originAllowed(req({
            host: "dockge.example.com",
        }))).toBe(true);
    });

    it("lets through a page on the same host, also behind a proxy", () => {
        expect(originAllowed(req({
            host: "dockge.example.com",
            origin: "https://dockge.example.com",
        }))).toBe(true);
        expect(originAllowed(req({
            "host": "10.0.0.5:5001",
            "x-forwarded-host": "dockge.example.com",
            "origin": "https://dockge.example.com",
        }))).toBe(true);
    });

    it("refuses a page on another site", () => {
        expect(originAllowed(req({
            host: "dockge.example.com",
            origin: "https://evil.example.net",
        }))).toBe(false);
        expect(originAllowed(req({
            host: "dockge.example.com",
            origin: "null",
        }))).toBe(false);
    });

    it("lets through origins listed in DOCKGE_MCP_ALLOWED_ORIGINS", () => {
        process.env.DOCKGE_MCP_ALLOWED_ORIGINS = "http://localhost:6274, https://tools.example.com/";
        try {
            expect(originAllowed(req({
                host: "dockge.example.com",
                origin: "http://localhost:6274",
            }))).toBe(true);
            expect(originAllowed(req({
                host: "dockge.example.com",
                origin: "https://tools.example.com",
            }))).toBe(true);
        } finally {
            delete process.env.DOCKGE_MCP_ALLOWED_ORIGINS;
        }
    });
});

describe("DOCKGE_MCP_ENABLED", () => {
    it("turns the MCP server on for true, 1 and yes, in any case", () => {
        try {
            for (const value of [ "true", "TRUE", " 1 ", "yes" ]) {
                process.env.DOCKGE_MCP_ENABLED = value;
                expect(mcpForcedByEnv()).toBe(true);
            }
        } finally {
            delete process.env.DOCKGE_MCP_ENABLED;
        }
    });

    it("leaves it to the setting when unset or anything else", () => {
        delete process.env.DOCKGE_MCP_ENABLED;
        expect(mcpForcedByEnv()).toBe(false);
        try {
            for (const value of [ "", "false", "0", "no", "on-ish" ]) {
                process.env.DOCKGE_MCP_ENABLED = value;
                expect(mcpForcedByEnv()).toBe(false);
            }
        } finally {
            delete process.env.DOCKGE_MCP_ENABLED;
        }
    });
});
