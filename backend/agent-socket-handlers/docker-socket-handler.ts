import { AgentSocketHandler } from "../agent-socket-handler";
import { DockgeServer } from "../dockge-server";
import { callbackError, callbackResult, checkLogin, DockgeSocket, socketTrigger, ValidationError } from "../util-server";
import { Stack } from "../stack";
import { Trash } from "../trash";
import { AgentSocket } from "../../common/agent-socket";
import { log } from "../log";
import { AUTO_UPDATE_DEFAULT, LooseObject } from "../../common/util-common";
import { UPDATE_TRIGGERS, UpdateTrigger } from "../../common/types";

/**
 * The revision a save was sent with, if any
 * @param revision What the client sent
 * @returns The revision, or undefined when none was sent
 */
function checkRevisionArg(revision : unknown) : string | undefined {
    if (revision === undefined || revision === null) {
        return undefined;
    }
    if (typeof(revision) !== "string") {
        throw new ValidationError("Revision must be a string");
    }
    return revision;
}

/**
 * A callback that also carries the stack's new revision, when there is one
 * @param callback The client's callback
 * @param revision The revision now on disk
 * @returns The callback to answer with
 */
function withRevision(callback : unknown, revision : string | undefined) : unknown {
    if (typeof(callback) !== "function" || revision === undefined) {
        return callback;
    }
    const answer = callback as (result : LooseObject) => void;
    return (result : LooseObject) => answer({
        ...result,
        revision,
    });
}

export class DockerSocketHandler extends AgentSocketHandler {
    create(socket : DockgeSocket, server : DockgeServer, agentSocket : AgentSocket) {
        // Do not call super.create()

        // The revision is optional and comes before the callback, which
        // socket.io always passes last: an older browser sends none
        agentSocket.on("deployStack", async (name : unknown, composeYAML : unknown, composeENV : unknown, isAdd : unknown, revision : unknown, callback? : unknown) => {
            if (typeof revision === "function") {
                callback = revision;
                revision = undefined;
            }

            // Set once the files are written, and sent back even when the
            // deploy then fails: the page's next try is not stale
            let savedRevision : string | undefined;

            try {
                checkLogin(socket);
                const stack = await this.saveStack(server, name, composeYAML, composeENV, isAdd, revision);
                savedRevision = stack.revision;
                await stack.deploy(socket);
                // Force a full rescan (useCache=false) because a new stack on disk
                // won't be in the cached managedStackList yet
                server.sendStackList(false);
                callbackResult({
                    ok: true,
                    msg: "Deployed",
                    msgi18n: true,
                    revision: savedRevision,
                }, callback);
                this.joinLogs(stack, socket);
            } catch (e) {
                callbackError(e, withRevision(callback, savedRevision));
            }
        });

        agentSocket.on("saveStack", async (name : unknown, composeYAML : unknown, composeENV : unknown, isAdd : unknown, revision : unknown, callback? : unknown) => {
            if (typeof revision === "function") {
                callback = revision;
                revision = undefined;
            }

            try {
                checkLogin(socket);
                const stack = await this.saveStack(server, name, composeYAML, composeENV, isAdd, revision);
                callbackResult({
                    ok: true,
                    msg: "Saved",
                    msgi18n: true,
                    // So the next save from this page is not taken as stale
                    revision: stack.revision,
                }, callback);
                // Force a full rescan (useCache=false) because a new stack on disk
                // won't be in the cached managedStackList yet
                server.sendStackList(false);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Kept apart from saveStack rather than added to its arguments: the
        // callback there is positional, so a new parameter would break every
        // agent that has not been upgraded yet
        agentSocket.on("saveStackOverride", async (name : unknown, composeOverrideYAML : unknown, revision : unknown, callback? : unknown) => {
            if (typeof revision === "function") {
                callback = revision;
                revision = undefined;
            }

            try {
                checkLogin(socket);

                const expected = checkRevisionArg(revision);

                if (typeof(name) !== "string") {
                    throw new ValidationError("Name must be a string");
                }

                if (typeof(composeOverrideYAML) !== "string") {
                    throw new ValidationError("Compose override must be a string");
                }

                const stack = await Stack.getStack(server, name);
                const newRevision = await stack.saveComposeOverride(composeOverrideYAML, expected);

                callbackResult({
                    ok: true,
                    msg: "Saved",
                    msgi18n: true,
                    revision: newRevision,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("deleteStack", async (name : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof(name) !== "string") {
                    throw new ValidationError("Name must be a string");
                }
                const stack = await Stack.getStack(server, name);

                let trashId : string;
                try {
                    trashId = await stack.delete(socket);
                } catch (e) {
                    // Force rescan after failed delete to reflect actual state
                    server.sendStackList(false);
                    throw e;
                }

                // Force a full rescan (useCache=false) because a stack was removed
                Stack.invalidateCache(name);
                server.sendStackList(false);
                callbackResult({
                    ok: true,
                    msg: trashId ? "stackMovedToTrash" : "Deleted",
                    msgi18n: true,
                    trashId,
                }, callback);

            } catch (e) {
                callbackError(e, callback);
            }
        });

        // The version of the image a service runs: from its labels, and on
        // request the registry tags that point at it. New in 2.4.0.
        for (const [ event, remote ] of [[ "getImageVersion", false ], [ "findImageTags", true ]] as const) {
            agentSocket.on(event, async (stackName : unknown, serviceName : unknown, callback) => {
                try {
                    checkLogin(socket);
                    if (typeof stackName !== "string" || typeof serviceName !== "string") {
                        throw new ValidationError("Stack and service names must be strings");
                    }
                    const stack = await Stack.getStack(server, stackName);
                    callbackResult({
                        ok: true,
                        imageVersion: remote ? await stack.findImageTags(serviceName) : await stack.imageVersion(serviceName),
                    }, callback);
                } catch (e) {
                    callbackError(e, callback);
                }
            });
        }

        // The trash: deleted stacks, kept for the retention period. New in
        // 2.4.0, so an older agent never answers these.
        agentSocket.on("getTrash", async (callback) => {
            try {
                checkLogin(socket);
                const retentionDays = await Trash.retentionDays();
                callbackResult({
                    ok: true,
                    retentionDays,
                    items: await new Trash(server.stacksDir).list(retentionDays),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("restoreTrash", async (id : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof id !== "string") {
                    throw new ValidationError("Id must be a string");
                }
                const name = await new Trash(server.stacksDir).restore(id);
                Stack.invalidateCache(name);
                server.sendStackList(false);
                callbackResult({
                    ok: true,
                    msg: "trashRestored",
                    msgi18n: true,
                    name,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("deleteTrash", async (id : unknown, callback) => {
            try {
                checkLogin(socket);
                if (typeof id !== "string") {
                    throw new ValidationError("Id must be a string");
                }
                await new Trash(server.stacksDir).remove(id);
                callbackResult({
                    ok: true,
                    msg: "Deleted",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("emptyTrash", async (callback) => {
            try {
                checkLogin(socket);
                const count = await new Trash(server.stacksDir).empty();
                callbackResult({
                    ok: true,
                    msg: "trashEmptied",
                    msgi18n: true,
                    count,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // getStackList - the stack list as an answer rather than a push, with
        // each stack's services. For the REST API of another Dockge, which has
        // no browser to push it to. New in 2.2.0.
        agentSocket.on("getStackList", async (callback) => {
            try {
                checkLogin(socket);

                const stackList = await Stack.getStackList(server, true);
                const result : Record<string, LooseObject> = {};

                for (const [ name, stack ] of stackList) {
                    await stack.loadServicesIfMissing();
                    result[name] = {
                        ...stack.getSimpleData(socket.endpoint),
                        services: Object.fromEntries(stack.services),
                    };
                }

                callbackResult({
                    ok: true,
                    stackList: result,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        agentSocket.on("getStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);

                if (stack.isManagedByDockge) {
                    this.joinLogs(stack, socket);
                }

                callbackResult({
                    ok: true,
                    stack: await stack.getData(socket.endpoint),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // requestStackList
        agentSocket.on("requestStackList", async (callback) => {
            try {
                checkLogin(socket);
                server.sendStackList(true);
                callbackResult({
                    ok: true,
                    msg: "Updated",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // updateStackTags
        agentSocket.on("updateStackTags", async (stackName : unknown, tags : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (!Array.isArray(tags)) {
                    throw new ValidationError("Tags must be an array");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.updateTags(tags);

                callbackResult({
                    ok: true,
                    msg: "Tags updated",
                    msgi18n: true,
                }, callback);

                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // setStackAutoUpdate
        agentSocket.on("setStackAutoUpdate", async (stackName : unknown, policy : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                // null means "no preference": remove the key and follow the global default
                if (typeof(policy) !== "boolean" && policy !== null) {
                    throw new ValidationError("Auto update must be true, false or null");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.setAutoUpdate(policy);

                let msg;
                if (policy === null) {
                    msg = "Auto update follows the global default";
                } else {
                    msg = policy ? "Auto update enabled" : "Auto update disabled";
                }

                callbackResult({
                    ok: true,
                    msg,
                }, callback);

                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // runAutoUpdate - update this instance's eligible stacks, with the settings
        // of the instance that asked for it. Sent by the auto update scheduler of a
        // master instance to each of its agents, so one schedule covers every stack
        // the user can see.
        agentSocket.on("runAutoUpdate", async (options : unknown, callback) => {
            try {
                checkLogin(socket);

                const data = (options ?? {}) as LooseObject;

                const updated = await server.autoUpdateManager.runNow({
                    defaultBehaviour: data.defaultBehaviour === "update" ? "update" : AUTO_UPDATE_DEFAULT,
                    pruneAfterUpdate: !!data.pruneAfterUpdate,
                    trigger: (UPDATE_TRIGGERS as unknown[]).includes(data.trigger) ? data.trigger as UpdateTrigger : "scheduled",
                    all: data.all === true,
                });

                callbackResult({
                    ok: true,
                    updated,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // startStack
        agentSocket.on("startStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.start(socket);
                callbackResult({
                    ok: true,
                    msg: "Started",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);

                this.joinLogs(stack, socket);

            } catch (e) {
                callbackError(e, callback);
            }
        });

        // stopStack
        agentSocket.on("stopStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.stop(socket);
                callbackResult({
                    ok: true,
                    msg: "Stopped",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // restartStack
        agentSocket.on("restartStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.restart(socket);
                callbackResult({
                    ok: true,
                    msg: "Restarted",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // checkStackImageUpdates - force an on-demand remote image update check
        agentSocket.on("checkStackImageUpdates", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);

                // Asked for by hand, so read the registries rather than reusing
                // what the last check saw
                Stack.forgetRemoteImageDigests();

                // Refresh remote digests, then recompute the update-available flags
                await stack.updateImageInfos();
                await stack.updateData();

                callbackResult({
                    ok: true,
                    msg: "checkedImageUpdates",
                    msgi18n: true,
                    stack: await stack.getData(socket.endpoint),
                }, callback);

                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // checkAllStacksImageUpdates - force an on-demand remote image update check for every managed stack
        agentSocket.on("checkAllStacksImageUpdates", async (callback) => {
            try {
                checkLogin(socket);

                const stackList = await Stack.getStackList(server, true);

                // Once for the whole sweep: the registries are asked again, but
                // an image several stacks share is still only looked up once
                Stack.forgetRemoteImageDigests();

                for (const stack of stackList.values()) {
                    if (!stack.isManagedByDockge) {
                        continue;
                    }
                    try {
                        await stack.updateImageInfos();
                        await stack.updateData();
                    } catch (e) {
                        log.error("checkAllStacksImageUpdates", `Stack "${stack.name}": ${e}`);
                    }
                }

                callbackResult({
                    ok: true,
                    msg: "checkedImageUpdates",
                    msgi18n: true,
                }, callback);

                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // updateStack
        agentSocket.on("updateStack", async (stackName: unknown, pruneAfterUpdate: unknown, pruneAllAfterUpdate: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (typeof(pruneAfterUpdate) !== "boolean") {
                    throw new ValidationError("pruneAfterUpdate must be a boolean");
                }

                if (typeof(pruneAllAfterUpdate) !== "boolean") {
                    throw new ValidationError("pruneAllAfterUpdate must be a boolean");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.update(socket, pruneAfterUpdate, pruneAllAfterUpdate, socketTrigger(socket));
                callbackResult({
                    ok: true,
                    msg: "Updated",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // down stack
        agentSocket.on("downStack", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.down(socket);
                callbackResult({
                    ok: true,
                    msg: "Downed",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // stop service
        agentSocket.on("stopService", async (stackName : unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (typeof(serviceName) !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.stopService(socket, serviceName);
                callbackResult({
                    ok: true,
                    msg: "Stopped",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // start service
        agentSocket.on("startService", async (stackName : unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (typeof(serviceName) !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.startService(socket, serviceName);
                callbackResult({
                    ok: true,
                    msg: "Started",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // restart service
        agentSocket.on("restartService", async (stackName : unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (typeof(serviceName) !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.restartService(socket, serviceName);
                callbackResult({
                    ok: true,
                    msg: "Restarted",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // recreate service
        agentSocket.on("recreateService", async (stackName : unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (typeof(serviceName) !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.recreateService(socket, serviceName);
                callbackResult({
                    ok: true,
                    msg: "Recreated",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // restart service
        agentSocket.on("updateService", async (stackName : unknown, serviceName: unknown, pruneAfterUpdate: unknown, pruneAllAfterUpdate: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (typeof(serviceName) !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                if (typeof(pruneAfterUpdate) !== "boolean") {
                    throw new ValidationError("pruneAfterUpdate must be a boolean");
                }

                if (typeof(pruneAllAfterUpdate) !== "boolean") {
                    throw new ValidationError("pruneAllAfterUpdate must be a boolean");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.updateService(socket, serviceName, pruneAfterUpdate, pruneAllAfterUpdate, socketTrigger(socket));
                callbackResult({
                    ok: true,
                    msg: "Updated",
                    msgi18n: true,
                }, callback);
                server.sendStackList(true);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Interactive Terminal for containers
        agentSocket.on("joinContainerTerminal", async (stackName : unknown, serviceName : unknown, shell : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string.");
                }

                if (typeof(serviceName) !== "string") {
                    throw new ValidationError("Service name must be a string.");
                }

                if (typeof(shell) !== "string") {
                    throw new ValidationError("Shell must be a string.");
                }

                const stack = await Stack.getStack(server, stackName);
                stack.joinContainerTerminal(socket, serviceName, shell);

                callbackResult({
                    ok: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Container log
        agentSocket.on("joinContainerLog", async (stackName : unknown, serviceName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                if (typeof(serviceName) !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.joinContainerLog(socket, serviceName);

                callbackResult({
                    ok: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Container inspect
        agentSocket.on("containerInspect", async (containerName: unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(containerName) !== "string") {
                    throw new ValidationError("Service name must be a string");
                }

                const inspectData = await server.getContainerInspectData(containerName);

                callbackResult({
                    ok: true,
                    inspectData
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // getStackLogs - a stack's recent log lines as an answer, for the REST
        // API and MCP of another Dockge, which have no terminal to stream
        // them to. New in 2.3.0.
        agentSocket.on("getStackLogs", async (stackName : unknown, options : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const opts = (options && typeof options === "object" ? options : {}) as LooseObject;
                const stack = await Stack.getStack(server, stackName);
                const result = await stack.readLogs({
                    service: typeof opts.service === "string" ? opts.service : undefined,
                    tail: typeof opts.tail === "number" ? opts.tail : undefined,
                    since: typeof opts.since === "string" ? opts.since : undefined,
                    timestamps: opts.timestamps === true,
                });

                callbackResult({
                    ok: true,
                    ...result,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Services status
        agentSocket.on("updateStackData", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                await stack.updateData();
                callbackResult({
                    ok: true,
                    stack: await stack.getData(socket.endpoint)
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Service stats
        agentSocket.on("updateServiceStats", async (stackName : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof(stackName) !== "string") {
                    throw new ValidationError("Stack name must be a string");
                }

                const stack = await Stack.getStack(server, stackName);
                callbackResult({
                    ok: true,
                    serviceStats: Object.fromEntries(await stack.getServiceStats())
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // getExternalNetworkList
        agentSocket.on("getDockerNetworkList", async (callback) => {
            try {
                checkLogin(socket);
                const dockerNetworkList = await server.getDockerNetworkList();
                callbackResult({
                    ok: true,
                    dockerNetworkList,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }

    /**
     * Show a client the stack's logs, as the stack page does.
     *
     * Not for the REST API of another Dockge: it never reads them, and its
     * connection stays open, so the log terminal would stream to it for good.
     * @param stack The stack
     * @param socket The client
     */
    protected joinLogs(stack : Stack, socket : DockgeSocket) {
        if (socket.origin !== "api") {
            stack.joinCombinedTerminal(socket);
        }
    }

    async saveStack(server : DockgeServer, name : unknown, composeYAML : unknown, composeENV : unknown, isAdd : unknown, revision? : unknown) : Promise<Stack> {
        // Check types
        if (typeof(name) !== "string") {
            throw new ValidationError("Name must be a string");
        }
        if (typeof(composeYAML) !== "string") {
            throw new ValidationError("Compose YAML must be a string");
        }
        if (typeof(composeENV) !== "string") {
            throw new ValidationError("Compose ENV must be a string");
        }
        if (typeof(isAdd) !== "boolean") {
            throw new ValidationError("isAdd must be a boolean");
        }

        const expected = checkRevisionArg(revision);

        const stack = new Stack(server, name, composeYAML, composeENV);
        await stack.save(isAdd, expected);

        // Invalidate the cache for this stack so subsequent reads get fresh data from disk
        Stack.invalidateCache(name);

        return stack;
    }

}

