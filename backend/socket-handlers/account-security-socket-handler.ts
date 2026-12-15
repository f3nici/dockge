import { SocketHandler } from "../socket-handler.js";
import { DockgeServer } from "../dockge-server";
import { callbackError, callbackResult, checkLogin, DockgeSocket, doubleCheckPassword, ValidationError } from "../util-server";
import { AccountSecurity, RelyingParty, resolveRelyingParty } from "../account-security";
import { loginRateLimiter } from "../rate-limiter";
import { User } from "../models/user";
import { R } from "redbean-node";
import { log } from "../log";

/**
 * The challenge each connection is waiting on, kept off the socket object so
 * nothing else can read or overwrite it. One at a time: a new set of options
 * replaces the last.
 */
const pending = new WeakMap<DockgeSocket, { kind : "register" | "login", challenge : string, rp : RelyingParty }>();

/**
 * @param socket The connection
 * @returns Who passkeys on it belong to
 */
function relyingParty(socket : DockgeSocket) : RelyingParty {
    return resolveRelyingParty(socket.handshake.headers.origin, socket.handshake.headers.host, socket.handshake.secure);
}

/**
 * @param socket The connection
 * @param kind Which ceremony
 * @returns The challenge it was given, once
 */
function takeChallenge(socket : DockgeSocket, kind : "register" | "login") {
    const entry = pending.get(socket);
    pending.delete(socket);
    if (!entry || entry.kind !== kind) {
        throw new ValidationError("passkeyNotVerified");
    }
    return entry;
}

/**
 * Settings → Security: passkeys and the authenticator code, and signing in
 * with a passkey.
 */
export class AccountSecuritySocketHandler extends SocketHandler {
    create(socket : DockgeSocket, server : DockgeServer) {

        // Public: options for "Sign in with a passkey"
        socket.on("passkeyLoginOptions", async (callback : unknown) => {
            try {
                const rp = relyingParty(socket);
                const options = await AccountSecurity.loginOptions(rp);
                pending.set(socket, { kind: "login",
                    challenge: options.challenge,
                    rp });
                callbackResult({ ok: true,
                    options }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Public: check the passkey and sign in
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        socket.on("passkeyLogin", async (response : unknown, callback : (result : any) => void) => {
            if (typeof callback !== "function") {
                return;
            }
            try {
                const clientIP = await server.getClientIP(socket);
                if (!await loginRateLimiter.pass(callback, 1, clientIP)) {
                    return;
                }

                const { challenge, rp } = takeChallenge(socket, "login");
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const userID = await AccountSecurity.login(response as any, challenge, rp);
                const user = userID ? await R.findOne("user", " id = ? AND active = 1 ", [ userID ]) as User : null;
                if (!user) {
                    log.warn("auth", `Passkey sign in refused. IP=${clientIP}`);
                    callback({ ok: false,
                        msg: "passkeyNotVerified",
                        msgi18n: true });
                    return;
                }

                await server.afterLogin(socket, user);
                log.info("auth", `Signed in user ${user.username} with a passkey. IP=${clientIP}`);
                callback({ ok: true,
                    token: User.createJWT(user, server.jwtSecret) });
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("getAccountSecurity", async (callback : unknown) => {
            try {
                checkLogin(socket);
                callbackResult({
                    ok: true,
                    passkeys: await AccountSecurity.listPasskeys(socket.userID),
                    authenticator: await AccountSecurity.authenticatorStatus(socket.userID),
                }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        // Adding a sign in method takes the password, so an unattended
        // session cannot be turned into a lasting one
        socket.on("passkeyRegisterOptions", async (currentPassword : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                await doubleCheckPassword(socket, currentPassword);
                const rp = relyingParty(socket);
                const options = await AccountSecurity.registrationOptions(socket.userID, rp);
                pending.set(socket, { kind: "register",
                    challenge: options.challenge,
                    rp });
                callbackResult({ ok: true,
                    options }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("passkeyRegister", async (response : unknown, name : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                const { challenge, rp } = takeChallenge(socket, "register");
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const passkey = await AccountSecurity.register(socket.userID, response as any, challenge, rp, name);
                log.info("auth", `Passkey "${passkey.name}" added`);
                callbackResult({ ok: true,
                    passkey }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("passkeyDelete", async (id : unknown, currentPassword : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                await doubleCheckPassword(socket, currentPassword);
                await AccountSecurity.deletePasskey(socket.userID, id);
                log.info("auth", "Passkey removed");
                callbackResult({ ok: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("authenticatorBegin", async (currentPassword : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                await doubleCheckPassword(socket, currentPassword);
                callbackResult({ ok: true,
                    ...await AccountSecurity.beginAuthenticator(socket.userID) }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("authenticatorConfirm", async (token : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                const recoveryCodes = await AccountSecurity.confirmAuthenticator(socket.userID, token);
                log.info("auth", "Authenticator code turned on");
                callbackResult({ ok: true,
                    recoveryCodes }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });

        socket.on("authenticatorDisable", async (currentPassword : unknown, callback : unknown) => {
            try {
                checkLogin(socket);
                await doubleCheckPassword(socket, currentPassword);
                await AccountSecurity.disableAuthenticator(socket.userID);
                log.info("auth", "Authenticator code turned off");
                callbackResult({ ok: true }, callback);
            } catch (e) {
                callbackError(e, callback);
            }
        });
    }
}
