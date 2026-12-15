import crypto from "crypto";

/**
 * Time-based one-time codes (RFC 6238): six digits, 30 second steps, SHA-1,
 * which is what every authenticator app reads from an otpauth:// link.
 * Ported from CareLane so the two behave the same.
 */

const DIGITS = 6;
const STEP_SECONDS = 30;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/**
 * A new random secret, base32 encoded
 * @param bytes Length of the secret
 * @returns The secret
 */
export function generateSecret(bytes = 20) : string {
    return base32Encode(crypto.randomBytes(bytes));
}

/**
 * The link an authenticator app reads from the QR code
 * @param secret Base32 secret
 * @param account Account label, the username
 * @param issuer Who the code is for
 * @returns otpauth:// URI
 */
export function otpauthUri(secret : string, account : string, issuer : string) : string {
    const label = encodeURIComponent(`${issuer}:${account}`);
    const params = new URLSearchParams({
        secret,
        issuer,
        algorithm: "SHA1",
        digits: String(DIGITS),
        period: String(STEP_SECONDS),
    });
    return `otpauth://totp/${label}?${params.toString()}`;
}

/**
 * RFC 4226 HOTP value for one counter
 * @param key Raw secret
 * @param counter Time step
 * @returns Six digit code
 */
function hotp(key : Buffer, counter : number) : string {
    const buf = Buffer.alloc(8);
    buf.writeUInt32BE(Math.floor(counter / 2 ** 32), 0);
    buf.writeUInt32BE(counter >>> 0, 4);
    const hmac = crypto.createHmac("sha1", key).update(buf).digest();
    const offset = hmac[hmac.length - 1] & 0xf;
    const binary = ((hmac[offset] & 0x7f) << 24) |
        ((hmac[offset + 1] & 0xff) << 16) |
        ((hmac[offset + 2] & 0xff) << 8) |
        (hmac[offset + 3] & 0xff);
    return String(binary % 10 ** DIGITS).padStart(DIGITS, "0");
}

/**
 * The code an app would show at a moment
 * @param secret Base32 secret
 * @param atMs Time in milliseconds
 * @returns Six digit code
 */
export function generateToken(secret : string, atMs = Date.now()) : string {
    return hotp(base32Decode(secret), Math.floor(atMs / 1000 / STEP_SECONDS));
}

/**
 * Which time step a code matches, one step either side of now
 * @param secret Base32 secret
 * @param token What was typed
 * @param atMs Time in milliseconds
 * @returns The matching step, or null
 */
export function matchStep(secret : string, token : unknown, atMs = Date.now()) : number | null {
    if (!secret || typeof token !== "string") {
        return null;
    }
    const clean = token.replace(/\D/g, "");
    if (clean.length !== DIGITS) {
        return null;
    }
    const key = base32Decode(secret);
    if (!key.length) {
        return null;
    }
    const counter = Math.floor(atMs / 1000 / STEP_SECONDS);
    for (let i = -1; i <= 1; i++) {
        const candidate = hotp(key, counter + i);
        if (crypto.timingSafeEqual(Buffer.from(candidate), Buffer.from(clean))) {
            return counter + i;
        }
    }
    return null;
}

/**
 * @param buffer Bytes
 * @returns Base32 text
 */
export function base32Encode(buffer : Buffer) : string {
    let bits = 0;
    let value = 0;
    let out = "";
    for (const byte of buffer) {
        value = (value << 8) | byte;
        bits += 8;
        while (bits >= 5) {
            out += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
            bits -= 5;
        }
    }
    if (bits > 0) {
        out += BASE32_ALPHABET[(value << (5 - bits)) & 31];
    }
    return out;
}

/**
 * @param input Base32 text
 * @returns Bytes
 */
export function base32Decode(input : string) : Buffer {
    const clean = String(input).toUpperCase().replace(/[^A-Z2-7]/g, "");
    let bits = 0;
    let value = 0;
    const out : number[] = [];
    for (const ch of clean) {
        value = (value << 5) | BASE32_ALPHABET.indexOf(ch);
        bits += 5;
        if (bits >= 8) {
            out.push((value >>> (bits - 8)) & 0xff);
            bits -= 8;
        }
    }
    return Buffer.from(out);
}
