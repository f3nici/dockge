import express, { Express, NextFunction, Request, Response, Router as ExpressRouter } from "express";
import { DockgeServer } from "../dockge-server";
import { Router } from "../router";
import { Settings } from "../settings";
import { log } from "../log";
import { checkApiKey } from "./api-router";
import { handleMcpBody, MCP_PROTOCOL_VERSIONS, McpTool, parseErrorBody } from "../mcp";
import { mcpTools } from "../mcp-tools";

/**
 * Whether the MCP server is on: set in Settings → API, or forced on with
 * DOCKGE_MCP_ENABLED=true.
 */
export async function mcpEnabled() : Promise<boolean> {
    return mcpForcedByEnv() || !!(await Settings.get("mcpEnabled"));
}

/**
 * Whether DOCKGE_MCP_ENABLED turns the MCP server on, whatever the setting says.
 */
export function mcpForcedByEnv() : boolean {
    const value = (process.env.DOCKGE_MCP_ENABLED ?? "").trim().toLowerCase();
    return value === "true" || value === "1" || value === "yes";
}

/**
 * Origins a browser-based MCP client may call from, besides the page's own,
 * from DOCKGE_MCP_ALLOWED_ORIGINS (comma separated).
 */
function allowedOrigins() : string[] {
    return (process.env.DOCKGE_MCP_ALLOWED_ORIGINS ?? "")
        .split(",")
        .map((origin) => origin.trim().replace(/\/+$/, ""))
        .filter((origin) => origin !== "");
}

/**
 * Whether a request's Origin header, when it has one, is one that may call.
 * Requests from programs send none; a browser always does, and a page on
 * another site must not reach the server through the user's browser.
 * @param req The request
 */
export function originAllowed(req : Request) : boolean {
    const origin = req.headers.origin;
    if (origin === undefined) {
        return true;
    }

    if (allowedOrigins().includes(origin.replace(/\/+$/, ""))) {
        return true;
    }

    let originHost : string;
    try {
        originHost = new URL(origin).host;
    } catch (e) {
        return false;
    }

    const forwardedHost = req.headers["x-forwarded-host"];
    const hosts = [ req.headers.host, ...(typeof forwardedHost === "string" ? forwardedHost.split(",") : []) ]
        .filter((host) : host is string => typeof host === "string")
        .map((host) => host.trim().toLowerCase());

    return hosts.includes(originHost.toLowerCase());
}

/**
 * The MCP server, at /mcp, for Claude and other MCP clients.
 *
 * Off until turned on in Settings → API or with DOCKGE_MCP_ENABLED=true, and
 * even then only answers requests with an API key, sent as
 * "Authorization: Bearer <key>" or in an X-API-Key header. A read-only key
 * sees and uses only the tools that change nothing.
 *
 * It speaks the Streamable HTTP transport without sessions: every request is
 * a POST and gets one JSON answer, so GET (a stream of server messages) and
 * DELETE (ending a session) are refused.
 */
export class McpRouter extends Router {
    create(app : Express, server : DockgeServer) : ExpressRouter {
        const router = express.Router();
        let tools : McpTool[] | undefined;

        router.all("/mcp", (req, res, next) => {
            if (req.method === "POST") {
                next();
                return;
            }
            res.setHeader("Allow", "POST");
            res.status(405).json({
                ok: false,
                error: "The MCP endpoint takes POST requests only",
            });
        });

        router.post("/mcp", (req, res, next) => {
            gate(req, res, next).catch(next);
        });

        router.post("/mcp", express.json({
            limit: "1mb",
        }));

        router.post("/mcp", (req, res, next) => {
            const caller = res.locals.mcpCaller;
            tools ??= mcpTools(server);

            handleMcpBody(req.body, {
                caller,
                tools,
                serverVersion: server.packageJSON.version ?? "",
            }).then((answer) => {
                if (answer === undefined) {
                    res.status(202).end();
                } else {
                    res.json(answer);
                }
            }).catch(next);
        });

        // A body that is not JSON
        router.use("/mcp", (err : unknown, _req : Request, res : Response, next : NextFunction) => {
            if (err instanceof SyntaxError || (typeof err === "object" && err !== null && (err as { type? : string }).type === "entity.parse.failed")) {
                res.status(400).json(parseErrorBody());
                return;
            }
            if (typeof err === "object" && err !== null && (err as { type? : string }).type === "entity.too.large") {
                res.status(413).json({
                    ok: false,
                    error: "The request is too large",
                });
                return;
            }
            log.error("mcp", `${err instanceof Error ? err.message : err}`);
            next(err);
        });

        return router;
    }
}

/**
 * Let a request through to the MCP server, or answer it with why not.
 * @param req The request
 * @param res The response
 * @param next Carries on with the request
 */
async function gate(req : Request, res : Response, next : NextFunction) {
    if (!await mcpEnabled()) {
        res.status(404).json({
            ok: false,
            error: "The MCP server is off. Turn it on under Settings → API, or set DOCKGE_MCP_ENABLED=true.",
        });
        return;
    }

    if (!originAllowed(req)) {
        log.warn("mcp", `Refused a request from origin ${req.headers.origin}`);
        res.status(403).json({
            ok: false,
            error: "Requests from this origin are not allowed. Add it to DOCKGE_MCP_ALLOWED_ORIGINS to allow it.",
        });
        return;
    }

    const version = req.headers["mcp-protocol-version"];
    if (typeof version === "string" && !MCP_PROTOCOL_VERSIONS.includes(version)) {
        res.status(400).json({
            ok: false,
            error: `Unsupported MCP protocol version ${version}. Supported: ${MCP_PROTOCOL_VERSIONS.join(", ")}`,
        });
        return;
    }

    const result = await checkApiKey(req, "The MCP server");
    if (!result.ok) {
        if (result.status === 401) {
            res.setHeader("WWW-Authenticate", "Bearer realm=\"Dockge\"");
        }
        res.status(result.status).json({
            ok: false,
            error: result.error,
        });
        return;
    }

    res.locals.mcpCaller = result.caller;
    next();
}
