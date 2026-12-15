import crypto from "crypto";
import bcrypt from "bcryptjs";
import { R } from "redbean-node";
import {
    generateAuthenticationOptions,
    generateRegistrationOptions,
    verifyAuthenticationResponse,
    verifyRegistrationResponse,
    type AuthenticationResponseJSON,
    type AuthenticatorTransport,
    type PublicKeyCredentialCreationOptionsJSON,
    type PublicKeyCredentialRequestOptionsJSON,
    type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { generateSecret, matchStep, otpauthUri } from "./totp";
import { ValidationError } from "./util-server";

/**
 * Passkeys and the optional authenticator code (STANDARDS.md section 4).
 *
 * A passkey signs somebody in on its own: it is registered with user
 * verification required, so the device has already checked a PIN or a
 * fingerprint. The authenticator code is a second step after a password only.
 */

const RECOVERY_CODE_COUNT = 10;

// Recovery codes carry 80 random bits, so the hash cost is not what protects
// them, and ten compares at a high cost would hold the event loop
const RECOVERY_CODE_COST = 10;

export interface RelyingParty {
    rpID : string;
    origin : string;
}

export interface PasskeyInfo {
    id : number;
    name : string;
    deviceType : string | null;
    backedUp : boolean;
    createdAt : string;
    lastUsedAt : string | null;
}

interface CredentialRow {
    id : number;
    user_id : number;
    credential_id : string;
    public_key : string;
    counter : number;
    transports : string | null;
    device_type : string | null;
    backed_up : number | boolean;
    name : string;
    created_at : string;
    last_used_at : string | null;
}

interface UserRow {
    id : number;
    username : string;
    active : number | boolean;
    totp_secret? : string | null;
    totp_enabled? : number | boolean;
    totp_last_step? : number | null;
    totp_recovery_codes? : string | null;
}

/**
 * @returns Now, as stored in the database
 */
function now() : string {
    return new Date().toISOString();
}

/**
 * Which site a passkey belongs to. The browser's Origin is used unless
 * DOCKGE_WEBAUTHN_ORIGIN / DOCKGE_WEBAUTHN_RP_ID pin it.
 * @param originHeader The socket's Origin header
 * @param host The socket's Host header
 * @param secure Whether the connection was HTTPS
 * @returns The relying party
 */
export function resolveRelyingParty(originHeader : unknown, host : unknown, secure : boolean) : RelyingParty {
    let origin = process.env.DOCKGE_WEBAUTHN_ORIGIN
        || (typeof originHeader === "string" && originHeader)
        || `${secure ? "https" : "http"}://${typeof host === "string" ? host : "localhost"}`;
    origin = origin.replace(/\/+$/, "");
    let rpID = process.env.DOCKGE_WEBAUTHN_RP_ID;
    if (!rpID) {
        try {
            rpID = new URL(origin).hostname;
        } catch {
            rpID = "localhost";
        }
    }
    return { rpID,
        origin };
}

/**
 * @param row Database row
 * @returns What the browser is shown
 */
function toInfo(row : CredentialRow) : PasskeyInfo {
    return {
        id: row.id,
        name: row.name,
        deviceType: row.device_type,
        backedUp: !!row.backed_up,
        createdAt: row.created_at,
        lastUsedAt: row.last_used_at,
    };
}

/**
 * @param transports Stored JSON
 * @returns The transports, if any were kept
 */
function parseTransports(transports : string | null) : AuthenticatorTransport[] | undefined {
    if (!transports) {
        return undefined;
    }
    try {
        return JSON.parse(transports);
    } catch {
        return undefined;
    }
}

/**
 * @param code A recovery code as typed
 * @returns It, lower case with no spaces or dashes
 */
function normaliseRecoveryCode(code : string) : string {
    return code.toLowerCase().replace(/[\s-]/g, "");
}

/**
 * @returns A readable code like a1b2-c3d4-e5f6-7a8b-9c0d
 */
function generateRecoveryCode() : string {
    return (crypto.randomBytes(10).toString("hex").match(/.{4}/g) as string[]).join("-");
}

/**
 * @param userID User
 * @returns Their row, or a validation error
 */
async function getUser(userID : number) : Promise<UserRow> {
    const user = await R.knex("user").where("id", userID).first() as UserRow | undefined;
    if (!user) {
        throw new ValidationError("authUserInactiveOrDeleted");
    }
    return user;
}

export class AccountSecurity {

    /**
     * @param userID User
     * @returns Their passkeys, oldest first
     */
    static async listPasskeys(userID : number) : Promise<PasskeyInfo[]> {
        const rows = await R.knex("webauthn_credential").where("user_id", userID).orderBy("id", "asc") as CredentialRow[];
        return rows.map(toInfo);
    }

    /**
     * @param userID User
     * @returns Whether the authenticator code is on, and recovery codes left
     */
    static async authenticatorStatus(userID : number) : Promise<{ enabled : boolean, recoveryCodesLeft : number }> {
        const user = await getUser(userID);
        let left = 0;
        if (user.totp_enabled && user.totp_recovery_codes) {
            try {
                left = (JSON.parse(user.totp_recovery_codes) as string[]).length;
            } catch {
                left = 0;
            }
        }
        return { enabled: !!user.totp_enabled,
            recoveryCodesLeft: left };
    }

    /**
     * Options for adding a passkey to a signed in user
     * @param userID User
     * @param rp Relying party
     * @returns Options for navigator.credentials.create
     */
    static async registrationOptions(userID : number, rp : RelyingParty) : Promise<PublicKeyCredentialCreationOptionsJSON> {
        const user = await getUser(userID);
        const existing = await R.knex("webauthn_credential").where("user_id", userID).select("credential_id", "transports") as CredentialRow[];
        return generateRegistrationOptions({
            rpName: "Dockge",
            rpID: rp.rpID,
            userID: new TextEncoder().encode(String(userID)),
            userName: user.username,
            attestationType: "none",
            excludeCredentials: existing.map((c) => ({
                id: c.credential_id,
                transports: parseTransports(c.transports),
            })),
            authenticatorSelection: {
                residentKey: "required",
                userVerification: "required",
            },
        });
    }

    /**
     * Check and keep a new passkey
     * @param userID User
     * @param response What the browser returned
     * @param expectedChallenge The challenge the options carried
     * @param rp Relying party
     * @param name What the user called it
     * @returns The passkey
     */
    static async register(userID : number, response : RegistrationResponseJSON, expectedChallenge : string, rp : RelyingParty, name : unknown) : Promise<PasskeyInfo> {
        let verification;
        try {
            verification = await verifyRegistrationResponse({
                response,
                expectedChallenge,
                expectedOrigin: rp.origin,
                expectedRPID: rp.rpID,
                requireUserVerification: true,
            });
        } catch {
            throw new ValidationError("passkeyNotVerified");
        }
        if (!verification.verified || !verification.registrationInfo) {
            throw new ValidationError("passkeyNotVerified");
        }

        const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
        const exists = await R.knex("webauthn_credential").where("credential_id", credential.id).first();
        if (exists) {
            throw new ValidationError("passkeyAlreadyAdded");
        }

        let label = typeof name === "string" ? name.trim().slice(0, 100) : "";
        if (!label) {
            label = credentialDeviceType === "multiDevice" ? "Passkey (synced)" : "Passkey (this device)";
        }

        const ts = now();
        const [ id ] = await R.knex("webauthn_credential").insert({
            user_id: userID,
            credential_id: credential.id,
            public_key: Buffer.from(credential.publicKey).toString("base64url"),
            counter: credential.counter ?? 0,
            transports: credential.transports ? JSON.stringify(credential.transports) : null,
            device_type: credentialDeviceType ?? null,
            backed_up: credentialBackedUp ? 1 : 0,
            name: label,
            created_at: ts,
            last_used_at: null,
        });
        return {
            id,
            name: label,
            deviceType: credentialDeviceType ?? null,
            backedUp: !!credentialBackedUp,
            createdAt: ts,
            lastUsedAt: null,
        };
    }

    /**
     * @param userID User
     * @param id Passkey
     */
    static async deletePasskey(userID : number, id : unknown) : Promise<void> {
        if (typeof id !== "number" || !Number.isInteger(id)) {
            throw new ValidationError("passkeyNotFound");
        }
        const deleted = await R.knex("webauthn_credential").where({ id,
            user_id: userID }).delete();
        if (!deleted) {
            throw new ValidationError("passkeyNotFound");
        }
    }

    /**
     * Options for signing in with any passkey on the device
     * @param rp Relying party
     * @returns Options for navigator.credentials.get
     */
    static loginOptions(rp : RelyingParty) : Promise<PublicKeyCredentialRequestOptionsJSON> {
        return generateAuthenticationOptions({
            rpID: rp.rpID,
            userVerification: "required",
            allowCredentials: [],
        });
    }

    /**
     * Check a passkey sign in
     * @param response What the browser returned
     * @param expectedChallenge The challenge the options carried
     * @param rp Relying party
     * @returns The user's id, or null when it does not check out
     */
    static async login(response : AuthenticationResponseJSON, expectedChallenge : string, rp : RelyingParty) : Promise<number | null> {
        if (!response || typeof response.id !== "string") {
            return null;
        }
        const row = await R.knex("webauthn_credential").where("credential_id", response.id).first() as CredentialRow | undefined;
        if (!row) {
            return null;
        }

        let verification;
        try {
            verification = await verifyAuthenticationResponse({
                response,
                expectedChallenge,
                expectedOrigin: rp.origin,
                expectedRPID: rp.rpID,
                credential: {
                    id: row.credential_id,
                    publicKey: Buffer.from(row.public_key, "base64url"),
                    counter: Number(row.counter),
                    transports: parseTransports(row.transports),
                },
                requireUserVerification: true,
            });
        } catch {
            return null;
        }
        if (!verification.verified) {
            return null;
        }

        await R.knex("webauthn_credential").where("id", row.id).update({
            counter: verification.authenticationInfo.newCounter,
            last_used_at: now(),
        });

        const user = await R.knex("user").where("id", row.user_id).first() as UserRow | undefined;
        if (!user || !user.active) {
            return null;
        }
        return user.id;
    }

    /**
     * Start turning the authenticator code on: a new secret, not yet in force
     * @param userID User
     * @returns The secret and the link for the QR code
     */
    static async beginAuthenticator(userID : number) : Promise<{ secret : string, uri : string }> {
        const user = await getUser(userID);
        if (user.totp_enabled) {
            throw new ValidationError("authenticatorAlreadyOn");
        }
        const secret = generateSecret();
        await R.knex("user").where("id", userID).update({
            totp_secret: secret,
            totp_enabled: false,
            totp_last_step: null,
            totp_recovery_codes: null,
        });
        return { secret,
            uri: otpauthUri(secret, user.username, "Dockge") };
    }

    /**
     * Turn the authenticator code on once a code from the app checks out
     * @param userID User
     * @param token The code from the app
     * @returns Recovery codes, shown once
     */
    static async confirmAuthenticator(userID : number, token : unknown) : Promise<string[]> {
        const user = await getUser(userID);
        if (user.totp_enabled) {
            throw new ValidationError("authenticatorAlreadyOn");
        }
        if (!user.totp_secret) {
            throw new ValidationError("authenticatorNotStarted");
        }
        const step = matchStep(user.totp_secret, token);
        if (step === null) {
            throw new ValidationError("authInvalidCode");
        }
        const codes = Array.from({ length: RECOVERY_CODE_COUNT }, generateRecoveryCode);
        const hashes = await Promise.all(codes.map((c) => bcrypt.hash(normaliseRecoveryCode(c), RECOVERY_CODE_COST)));
        await R.knex("user").where("id", userID).update({
            totp_enabled: true,
            totp_last_step: step,
            totp_recovery_codes: JSON.stringify(hashes),
        });
        return codes;
    }

    /**
     * @param userID User
     */
    static async disableAuthenticator(userID : number) : Promise<void> {
        await R.knex("user").where("id", userID).update({
            totp_enabled: false,
            totp_secret: null,
            totp_last_step: null,
            totp_recovery_codes: null,
        });
    }

    /**
     * @param user The user row, or bean, from the password check
     * @returns Whether a second step is needed
     */
    static needsCode(user : object) : boolean {
        return !!(user as { totp_enabled? : unknown }).totp_enabled;
    }

    /**
     * Check the second step: an app code, or one unused recovery code
     * @param userID User
     * @param token What was typed
     * @returns Whether it checks out
     */
    static async verifyCode(userID : number, token : unknown) : Promise<boolean> {
        if (typeof token !== "string" || !token.trim()) {
            return false;
        }
        const user = await getUser(userID);
        if (!user.totp_enabled || !user.totp_secret) {
            return false;
        }

        const step = matchStep(user.totp_secret, token);
        if (step !== null) {
            // A code already used, or an older one, is refused
            if (user.totp_last_step !== null && user.totp_last_step !== undefined && step <= Number(user.totp_last_step)) {
                return false;
            }
            await R.knex("user").where("id", userID).update({ totp_last_step: step });
            return true;
        }

        if (!user.totp_recovery_codes) {
            return false;
        }
        let hashes : string[];
        try {
            hashes = JSON.parse(user.totp_recovery_codes);
        } catch {
            return false;
        }
        const candidate = normaliseRecoveryCode(token);
        for (let i = 0; i < hashes.length; i++) {
            if (await bcrypt.compare(candidate, hashes[i])) {
                hashes.splice(i, 1);
                await R.knex("user").where("id", userID).update({ totp_recovery_codes: JSON.stringify(hashes) });
                return true;
            }
        }
        return false;
    }
}
