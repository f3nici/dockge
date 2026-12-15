import { Algorithm, hash as argon2Hash, verify as argon2Verify } from "@node-rs/argon2";
import bcrypt from "bcryptjs";
import crypto from "crypto";

/**
 * argon2id at OWASP's settings: 19 MiB of memory, 2 passes, 1 lane.
 * The Fenici standard sets these for every app.
 */
const ARGON2_OPTIONS = {
    algorithm: Algorithm.Argon2id,
    memoryCost: 19 * 1024,
    timeCost: 2,
    parallelism: 1,
    outputLen: 32,
};

const ARGON2_PREFIX = `$argon2id$v=19$m=${ARGON2_OPTIONS.memoryCost},t=${ARGON2_OPTIONS.timeCost},p=${ARGON2_OPTIONS.parallelism}$`;

/**
 * Hash a password with argon2id
 *
 * The work runs on libuv's thread pool, so the event loop is not blocked
 * while other sockets are waiting.
 * @param {string} password Password to hash
 * @returns {Promise<string>} Hash
 */
export function generatePasswordHash(password : string) : Promise<string> {
    return argon2Hash(password, ARGON2_OPTIONS);
}

/**
 * Verify a password against a hash. An argon2id hash, or a bcrypt one
 * from before argon2id, both check out.
 * @param {string} password Password to verify
 * @param {string} hash Hash to verify against
 * @returns {Promise<boolean>} Does the password match the hash?
 */
export async function verifyPassword(password : string, hash : string) : Promise<boolean> {
    if (typeof password !== "string" || typeof hash !== "string" || !hash) {
        return false;
    }
    if (hash.startsWith("$argon2")) {
        try {
            return await argon2Verify(hash, password);
        } catch {
            return false;
        }
    }
    if (/^\$2[aby]\$/.test(hash)) {
        return bcrypt.compare(password, hash);
    }
    return false;
}

/**
 * Whether a stored hash should be replaced at the next sign-in: anything
 * that is not argon2id at the current settings.
 * @param {string} hash The stored hash
 * @returns {boolean} Rehash it
 */
export function needsRehash(hash : string) : boolean {
    return typeof hash !== "string" || !hash.startsWith(ARGON2_PREFIX);
}

export const SHAKE256_LENGTH = 16;

/**
 * @param {string} data The data to be hashed
 * @param {number} len Output length of the hash
 * @returns {string} The hashed data in hex format
 */
export function shake256(data : string, len : number) {
    if (!data) {
        return "";
    }
    return crypto.createHash("shake256", { outputLength: len })
        .update(data)
        .digest("hex");
}
