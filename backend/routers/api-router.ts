import express, { Express, NextFunction, Request, Response, Router as ExpressRouter } from "express";
import childProcessAsync from "promisify-child-process";
import { DockgeServer } from "../dockge-server";
import { Router } from "../router";
import { log } from "../log";
import { Stack } from "../stack";
import { Settings } from "../settings";
import { ApiCaller, ApiKeys } from "../api-keys";
import { allows, restAccess } from "../access";
import { AutoUpdateManager } from "../auto-update";
import { KumaRateLimiter } from "../rate-limiter";
import { clientIPFrom } from "../util-server";
import { ApiError, errorStatus, parsePolicy, policyName } from "../api-views";
import {
    AGENT_ACTION_TIMEOUT,
    AGENT_QUERY_TIMEOUT,
    AGENT_UPDATE_ALL_TIMEOUT,
    askAgent,
    checkStackUpdates,
    endpointOf,
    listAgents,
    listStacks,
    managedStack,
    readyAgent,
    refuseIfRunning,
    runStackAction,
    schedulerStatus,
    stackLogs,
    stackStatus,
    updateHistory,
    updateHistoryEntry,
    updateStack,
} from "../stack-operations";
import { LooseObject, resolveAutoUpdate } from "../../common/util-common";
import { AutoUpdateDefault, AutoUpdateRunOptions, SimpleStackData, UpdateHistoryFilter } from "../../common/types";

/**
 * Requests with a wrong key, budgeted per client address. A key has 256
 * random bits, so this is not what keeps one from being guessed; it keeps a
 * misconfigured client from filling the log.
 */
const authFailureLimiter = new KumaRateLimiter({
    tokensPerInterval: 30,
    interval: "minute",
    fireImmediately: true,
    globalTokensPerInterval: 300,
    errorMessage: "Too many requests with a wrong API key, try again later.",
});

type ApiRequest = Request & { apiCaller? : ApiCaller };

/**
 * The REST API, for Home Assistant and other automation.
 *
 * Off until a key exists: one created under Settings → API, or one set in the
 * DOCKGE_API_KEY environment variable. Requests send it in an X-API-Key
 * header, or as "Authorization: Bearer <key>". What a key may do
 * depends on its access level, see access.ts.
 *
 * The endpoints and what they send follow the REST API of finder39/dockge, so
 * its Home Assistant integration works against this one too. Every endpoint
 * that is about one instance takes ?endpoint=, which is an agent's endpoint or
 * its name; without it, it is about this instance, or about all of them for
 * lists.
 */
export class ApiRouter extends Router {
    create(app : Express, server : DockgeServer) : ExpressRouter {
        const router = express.Router();

        router.use("/api", express.json({
            limit: "100kb",
        }));

        // Public: says the API is there, and nothing about what is behind it
        router.get("/api/health", (_req, res) => {
            res.json({
                ok: true,
                status: "ok",
                version: server.packageJSON.version,
            });
        });

        router.use("/api", (req, res, next) => {
            authenticate(req as ApiRequest, res, next).catch(next);
        });

        // Agents

        router.get("/api/agents", handle(async () => {
            return {
                agents: await listAgents(server, false),
            };
        }));

        router.get("/api/agents/status", handle(async () => {
            return {
                agents: await listAgents(server, true),
            };
        }));

        // Stacks

        router.get("/api/stacks", handle(async (req) => {
            return {
                ...await listStacks(server, await requestedEndpoint(req)),
            };
        }));

        router.get("/api/stacks/:name/status", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            return {
                stack: await stackStatus(server, req.params.name, endpoint),
            };
        }));

        // Recent log lines, as text. ?service= for one service, ?tail= for how
        // many lines per container, ?since= for a duration such as 30m or a
        // timestamp, ?timestamps=true to prefix each line with its time.
        router.get("/api/stacks/:name/logs", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            return {
                ...await stackLogs(server, req.params.name, endpoint, {
                    service: typeof req.query.service === "string" ? req.query.service : undefined,
                    tail: queryNumber(req.query.tail),
                    since: typeof req.query.since === "string" ? req.query.since : undefined,
                    timestamps: req.query.timestamps === "true",
                }),
                endpoint,
            };
        }));

        router.post("/api/stacks/:name/update", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            const { prune, pruneAll } = pruneOptions(req.body);
            return {
                message: await updateStack(server, req.params.name, endpoint, prune, pruneAll),
                endpoint,
            };
        }));

        for (const action of [ "start", "stop", "restart" ] as const) {
            router.post(`/api/stacks/:name/${action}`, handle(async (req) => {
                const endpoint = await requestedEndpoint(req) ?? "";
                return {
                    message: await runStackAction(server, req.params.name, action, endpoint),
                    endpoint,
                };
            }));
        }

        router.post("/api/stacks/:name/check-updates", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            return {
                imageUpdatesAvailable: await checkStackUpdates(server, req.params.name, endpoint),
                endpoint,
            };
        }));

        router.get("/api/stacks/:name/auto-update", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            const defaultBehaviour = await AutoUpdateManager.getDefaultBehaviour();

            let stack : SimpleStackData;
            if (endpoint === "") {
                stack = (await Stack.getStack(server, req.params.name)).getSimpleData("");
            } else {
                stack = (await askAgent(server, endpoint, "updateStackData", AGENT_QUERY_TIMEOUT, req.params.name)).stack;
            }

            return {
                autoUpdate: !!stack.isManagedByDockge && resolveAutoUpdate(stack.autoUpdate ?? null, defaultBehaviour),
                policy: policyName(stack.autoUpdate),
                endpoint,
            };
        }));

        router.put("/api/stacks/:name/auto-update", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            const policy = parsePolicy(req.body);

            if (endpoint === "") {
                const stack = await managedStack(server, req.params.name);
                await stack.setAutoUpdate(policy);
                server.sendStackList(true);
            } else {
                await askAgent(server, endpoint, "setStackAutoUpdate", AGENT_QUERY_TIMEOUT, req.params.name, policy);
            }

            return {
                policy: policyName(policy),
                endpoint,
            };
        }));

        // Updates across stacks

        // Answered as soon as the run has started: updating every stack can take
        // far longer than a client will wait. GET /api/scheduler says whether a
        // run is still going, and the update history what it did.
        router.post("/api/update-all", handle(async (req, res) => {
            const endpoint = await requestedEndpoint(req);
            const { prune } = pruneOptions(req.body, !!(await Settings.get("autoUpdatePrune")));

            if (endpoint !== undefined && endpoint !== "") {
                await readyAgent(server, endpoint);
                const options : AutoUpdateRunOptions = {
                    defaultBehaviour: await AutoUpdateManager.getDefaultBehaviour(),
                    pruneAfterUpdate: prune,
                    trigger: "api",
                    all: true,
                };
                askAgent(server, endpoint, "runAutoUpdate", AGENT_UPDATE_ALL_TIMEOUT, options)
                    .catch((e) => log.error("api", `Update all on ${endpoint} failed: ${e instanceof Error ? e.message : e}`));
            } else {
                const defaultBehaviour = await AutoUpdateManager.getDefaultBehaviour();

                // Checked with nothing awaited between it and runNow(), which
                // marks the run as going before it awaits anything itself: two
                // requests at once would otherwise both be told it started
                refuseIfRunning(server);

                // Without an endpoint every instance is updated, the way an
                // auto update run covers them all. With "" only this one.
                const run = endpoint === undefined
                    ? server.autoUpdateManager.runNow(undefined, {
                        trigger: "api",
                        all: true,
                        pruneAfterUpdate: prune,
                    })
                    : server.autoUpdateManager.runNow({
                        defaultBehaviour,
                        pruneAfterUpdate: prune,
                        trigger: "api",
                        all: true,
                    });
                run.catch((e) => log.error("api", `Update all failed: ${e instanceof Error ? e.message : e}`));
            }

            res.status(202);
            return {
                started: true,
                message: "Updating every running stack that is behind",
            };
        }));

        router.post("/api/system/prune", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            const body = (req.body ?? {}) as LooseObject;

            // All unused images unless told otherwise, as on finder39/dockge;
            // volumes only when asked, since they hold data
            const all = body.all === undefined ? true : body.all === true;
            const volumes = body.volumes === true;

            if (endpoint === "") {
                const args = [ "system", "prune", "-f" ];
                if (all) {
                    args.push("-a");
                }
                if (volumes) {
                    args.push("--volumes");
                }
                const result = await childProcessAsync.spawn("docker", args, {
                    encoding: "utf-8",
                });
                return {
                    output: result.stdout?.toString() ?? "",
                    endpoint,
                };
            }

            const res = await askAgent(server, endpoint, "dockerSystemPrune", AGENT_ACTION_TIMEOUT, all, volumes);
            return {
                output: res.msg ?? "",
                endpoint,
            };
        }));

        // Update history

        router.get("/api/update-history", handle(async (req) => {
            const endpoint = await requestedEndpoint(req);
            const filter : UpdateHistoryFilter = {
                limit: queryNumber(req.query.limit),
                offset: queryNumber(req.query.offset),
            };

            if (typeof req.query.stack === "string" && req.query.stack !== "") {
                filter.stackName = req.query.stack;
            }
            if (typeof req.query.search === "string") {
                filter.search = req.query.search;
            }
            if (typeof req.query.trigger === "string") {
                filter.triggerType = req.query.trigger as UpdateHistoryFilter["triggerType"];
            }
            if (req.query.success === "true" || req.query.success === "false") {
                filter.success = req.query.success === "true";
            }

            return {
                ...await updateHistory(server, endpoint, filter),
            };
        }));

        router.get("/api/update-history/:id", handle(async (req) => {
            const endpoint = await requestedEndpoint(req) ?? "";
            return {
                entry: await updateHistoryEntry(server, Number(req.params.id), endpoint),
            };
        }));

        // Auto update schedule

        router.get("/api/scheduler", handle(async () => {
            return {
                ...await schedulerStatus(server),
            };
        }));

        router.put("/api/scheduler", handle(async (req) => {
            const body = (req.body ?? {}) as LooseObject;
            const data : LooseObject = {};

            if (body.enabled !== undefined) {
                if (typeof body.enabled !== "boolean") {
                    throw new ApiError(400, "enabled must be a boolean");
                }
                data.autoUpdateEnabled = body.enabled;
            }

            if (body.cronExpression !== undefined) {
                if (typeof body.cronExpression !== "string") {
                    throw new ApiError(400, "cronExpression must be a string");
                }
                try {
                    AutoUpdateManager.validateCron(body.cronExpression);
                } catch (e) {
                    throw new ApiError(400, "Invalid cron expression");
                }
                data.autoUpdateCron = body.cronExpression;
            }

            if (body.defaultBehaviour !== undefined) {
                if (body.defaultBehaviour !== "none" && body.defaultBehaviour !== "update") {
                    throw new ApiError(400, "defaultBehaviour must be \"none\" or \"update\"");
                }
                data.autoUpdateDefault = body.defaultBehaviour as AutoUpdateDefault;
            }

            if (body.pruneAfterUpdate !== undefined) {
                if (typeof body.pruneAfterUpdate !== "boolean") {
                    throw new ApiError(400, "pruneAfterUpdate must be a boolean");
                }
                data.autoUpdatePrune = body.pruneAfterUpdate;
            }

            if (Object.keys(data).length > 0) {
                await Settings.setSettings("general", data);
                await server.autoUpdateManager.schedule();
                server.sendScheduleStatus();
            }

            return {
                nextAutoUpdate: server.getScheduleStatus().nextAutoUpdate,
            };
        }));

        // Run auto update now, as "Update now" in Settings does. Answered as
        // soon as it has started, like /api/update-all.
        router.post("/api/scheduler/trigger", handle(async (_req, res) => {
            refuseIfRunning(server);

            server.autoUpdateManager.runNow(undefined, { trigger: "api" })
                .catch((e) => log.error("api", `Auto update failed: ${e instanceof Error ? e.message : e}`));

            res.status(202);
            return {
                started: true,
            };
        }));

        // Anything else under /api is not a page of the web interface
        router.use("/api", (_req, res) => {
            res.status(404).json({
                ok: false,
                error: "Not found",
            });
        });

        router.use("/api", (e : unknown, _req : Request, res : Response, _next : NextFunction) => {
            const status = (e as { status? : number }).status ?? errorStatus(e);
            if (status >= 500) {
                log.error("api", e);
            }
            res.status(status).json({
                ok: false,
                error: status === 400 && (e as { type? : string }).type === "entity.parse.failed" ? "The request body is not valid JSON" : errorMessage(e),
            });
        });

        return router;
    }
}

/**
 * Wrap a route: JSON out, errors turned into a status and an error message.
 * @param fn The route. What it returns is sent, with ok: true.
 */
function handle(fn : (req : ApiRequest, res : Response) => Promise<LooseObject>) {
    return (req : Request, res : Response) => {
        fn(req as ApiRequest, res).then((body) => {
            res.json({
                ok: true,
                ...body,
            });
        }).catch((e) => {
            const status = errorStatus(e);
            if (status >= 500) {
                log.error("api", `${req.method} ${req.path}: ${e instanceof Error ? e.message : e}`);
            }
            res.status(status).json({
                ok: false,
                error: errorMessage(e),
            });
        });
    };
}

/**
 * @param e An error
 * @returns What to tell the client about it
 */
function errorMessage(e : unknown) : string {
    return e instanceof Error ? e.message : String(e);
}

/**
 * Check the key a request was made with.
 * @param req The request
 * @param res The response
 * @param next Carries on with the request
 */
async function authenticate(req : ApiRequest, res : Response, next : NextFunction) {
    const result = await checkApiKey(req, "The REST API");

    if (!result.ok) {
        res.status(result.status).json({
            ok: false,
            error: result.error,
        });
        return;
    }

    const needs = restAccess(req.method, req.path);
    if (!allows(result.caller.access, needs)) {
        res.status(403).json({
            ok: false,
            error: `This needs an API key with "${needs}" access; this one has "${result.caller.access}"`,
        });
        return;
    }

    req.apiCaller = result.caller;
    next();
}

/**
 * Check the API key a request was sent with: the REST API and the MCP server
 * both take the keys created under Settings → API.
 * @param req The request
 * @param what What is being reached, for the message when there are no keys
 * @returns Who the request is made as, or the status and message to refuse it with
 */
export async function checkApiKey(req : Request, what : string) : Promise<{ ok : true, caller : ApiCaller } | { ok : false, status : number, error : string }> {
    if (!await ApiKeys.anyConfigured()) {
        return {
            ok: false,
            status: 503,
            error: `${what} is off. Create an API key under Settings → API to turn it on.`,
        };
    }

    const key = requestKey(req);
    const caller = key ? await ApiKeys.verify(key) : null;

    if (!caller) {
        const ip = await clientIP(req);
        if (!await authFailureLimiter.pass(() => {}, 1, ip)) {
            return {
                ok: false,
                status: 429,
                error: authFailureLimiter.errorMessage,
            };
        }

        log.warn("api", `${req.method} ${req.path} with ${key ? "a wrong" : "no"} API key, IP=${ip}`);
        return {
            ok: false,
            status: 401,
            error: "Invalid or missing API key",
        };
    }

    return {
        ok: true,
        caller,
    };
}

/**
 * @param req A request
 * @returns The API key it was sent with, if any
 */
function requestKey(req : Request) : string | undefined {
    const header = req.headers["x-api-key"];
    if (typeof header === "string" && header !== "") {
        return header;
    }

    const authorization = req.headers.authorization;
    if (typeof authorization === "string" && /^Bearer\s+/i.test(authorization)) {
        return authorization.replace(/^Bearer\s+/i, "").trim();
    }

    return undefined;
}

/**
 * The client's address, read the same way as for a login.
 * @param req A request
 */
async function clientIP(req : Request) : Promise<string> {
    return clientIPFrom(req.socket.remoteAddress, req.headers, !!await Settings.get("trustProxy"));
}

/**
 * The instance a request is about, from ?endpoint=.
 * @param req The request
 * @returns The endpoint ("" for this instance), or undefined when the request
 * does not say
 */
async function requestedEndpoint(req : Request) : Promise<string | undefined> {
    return endpointOf(req.query.endpoint);
}

/**
 * Prune options from a request body. Off unless asked for, as in the update
 * dialog.
 * @param body The request body
 * @param defaultPrune Whether to prune when the body does not say
 */
function pruneOptions(body : unknown, defaultPrune = false) : { prune : boolean, pruneAll : boolean } {
    const data = (body && typeof body === "object" ? body : {}) as LooseObject;
    const prune = data.prune === undefined ? defaultPrune : data.prune === true;
    return {
        prune,
        pruneAll: prune && data.pruneAll === true,
    };
}

/**
 * @param value A query parameter
 * @returns It as a number, if it is one
 */
function queryNumber(value : unknown) : number | undefined {
    if (typeof value !== "string" || value === "") {
        return undefined;
    }
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
}
