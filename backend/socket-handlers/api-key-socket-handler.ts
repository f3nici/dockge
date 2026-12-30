import { SocketHandler } from "../socket-handler.js";
import { DockgeServer } from "../dockge-server";
import { callbackError, callbackResult, checkLogin, DockgeSocket, doubleCheckPassword, ValidationError } from "../util-server";
import { ApiKeys, envKeyAccess } from "../api-keys";
import { Settings } from "../settings";
import { log } from "../log";
import { mcpEnabled, mcpForcedByEnv } from "../routers/mcp-router";

/**
 * Settings → API: the keys the REST API accepts.
 */
export class ApiKeySocketHandler extends SocketHandler {
    create(socket : DockgeSocket, server : DockgeServer) {

        socket.on("getApiKeys", async (callback) => {
            try {
                checkLogin(socket);

                callbackResult({
                    ok: true,
                    keys: await ApiKeys.list(),
                    // Set in the environment, so it can be mentioned but not managed
                    envKey: !!process.env.DOCKGE_API_KEY,
                    envKeyAccess: envKeyAccess(),
                    mcpEnabled: await mcpEnabled(),
                    // DOCKGE_MCP_ENABLED turns it on whatever the setting says
                    mcpForcedByEnv: mcpForcedByEnv(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("createApiKey", async (name : unknown, access : unknown, currentPassword : unknown, callback) => {
            try {
                checkLogin(socket);

                // A key with full access can do anything a logged in user can,
                // from anywhere, so creating one takes the password, the same as
                // turning authentication off does
                if (!await Settings.get("disableAuth")) {
                    await doubleCheckPassword(socket, currentPassword);
                }

                const { key, info } = await ApiKeys.create(name, access);
                log.info("api", `API key "${info.name}" created with ${info.access} access`);

                callbackResult({
                    ok: true,
                    key,
                    info,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("setApiKeyAccess", async (id : unknown, access : unknown, currentPassword : unknown, callback) => {
            try {
                checkLogin(socket);

                if (!await Settings.get("disableAuth")) {
                    await doubleCheckPassword(socket, currentPassword);
                }

                await ApiKeys.setAccess(id, access);
                log.info("api", `API key ${id} now has ${access} access`);

                callbackResult({
                    ok: true,
                    msg: "Saved",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("setMcpEnabled", async (enabled : unknown, callback) => {
            try {
                checkLogin(socket);

                if (typeof enabled !== "boolean") {
                    throw new ValidationError("enabled must be a boolean");
                }

                await Settings.set("mcpEnabled", enabled);
                log.info("mcp", `MCP server turned ${enabled ? "on" : "off"}`);

                callbackResult({
                    ok: true,
                    mcpEnabled: await mcpEnabled(),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("deleteApiKey", async (id : unknown, callback) => {
            try {
                checkLogin(socket);

                await ApiKeys.revoke(id);
                log.info("api", `API key ${id} deleted`);

                callbackResult({
                    ok: true,
                    msg: "apiKeyDeleted",
                    msgi18n: true,
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}
