import { describe, it, expect } from "vitest";
import bcrypt from "bcryptjs";
import {
    SHAKE256_LENGTH,
    generatePasswordHash,
    needsRehash,
    shake256,
    verifyPassword,
} from "../backend/password-hash";

describe("password hashing", () => {
    it("generates an argon2id hash at OWASP's settings that verifies against the original password", async () => {
        const hash = await generatePasswordHash("super-secret");
        expect(hash).not.toBe("super-secret");
        expect(hash.startsWith("$argon2id$v=19$m=19456,t=2,p=1$")).toBe(true);
        expect(needsRehash(hash)).toBe(false);
        expect(await verifyPassword("super-secret", hash)).toBe(true);
    });

    it("rejects an incorrect password", async () => {
        const hash = await generatePasswordHash("super-secret");
        expect(await verifyPassword("wrong-password", hash)).toBe(false);
    });

    it("produces a different hash each time (salted)", async () => {
        expect(await generatePasswordHash("same")).not.toBe(await generatePasswordHash("same"));
    });

    it("still verifies a bcrypt hash from before argon2id, and asks for it to be rehashed", async () => {
        const old = await bcrypt.hash("super-secret", 10);
        expect(await verifyPassword("super-secret", old)).toBe(true);
        expect(await verifyPassword("wrong-password", old)).toBe(false);
        expect(needsRehash(old)).toBe(true);
    });

    it("asks for an argon2id hash at weaker settings to be rehashed", () => {
        expect(needsRehash("$argon2id$v=19$m=4096,t=3,p=1$c2FsdHNhbHQ$aGFzaGhhc2g")).toBe(true);
    });

    it("refuses an empty, unknown or broken hash rather than throwing", async () => {
        expect(await verifyPassword("x", "")).toBe(false);
        expect(await verifyPassword("x", "plaintext")).toBe(false);
        expect(await verifyPassword("x", "$argon2id$broken")).toBe(false);
    });
});

describe("shake256", () => {
    it("returns an empty string for empty input", () => {
        expect(shake256("", SHAKE256_LENGTH)).toBe("");
    });

    it("returns a deterministic hex string of the requested length", () => {
        const hash = shake256("dockge", SHAKE256_LENGTH);
        expect(hash).toMatch(/^[0-9a-f]+$/);
        // hex string length is twice the byte length
        expect(hash).toHaveLength(SHAKE256_LENGTH * 2);
        expect(hash).toBe(shake256("dockge", SHAKE256_LENGTH));
    });

    it("returns different hashes for different inputs", () => {
        expect(shake256("a", SHAKE256_LENGTH)).not.toBe(shake256("b", SHAKE256_LENGTH));
    });
});
