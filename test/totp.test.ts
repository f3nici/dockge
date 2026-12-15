import { describe, it, expect, vi, afterEach } from "vitest";

vi.mock("redbean-node", () => ({ R: {} }));

import { base32Decode, base32Encode, generateSecret, generateToken, matchStep, otpauthUri } from "../backend/totp";
import { AccountSecurity, resolveRelyingParty } from "../backend/account-security";

// RFC 6238 appendix B, SHA-1, cut to six digits
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("totp", () => {
    it("matches the RFC 6238 test vectors", () => {
        expect(RFC_SECRET).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
        expect(generateToken(RFC_SECRET, 59 * 1000)).toBe("287082");
        expect(generateToken(RFC_SECRET, 1111111109 * 1000)).toBe("081804");
        expect(generateToken(RFC_SECRET, 1234567890 * 1000)).toBe("005924");
    });

    it("round trips base32", () => {
        const bytes = Buffer.from([ 0, 1, 2, 250, 255, 9, 77 ]);
        expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
        expect(base32Decode(generateSecret()).length).toBe(20);
    });

    it("accepts one step either side and nothing further", () => {
        const at = 1700000000 * 1000;
        const step = Math.floor(at / 30000);
        expect(matchStep(RFC_SECRET, generateToken(RFC_SECRET, at), at)).toBe(step);
        expect(matchStep(RFC_SECRET, generateToken(RFC_SECRET, at - 30000), at)).toBe(step - 1);
        expect(matchStep(RFC_SECRET, generateToken(RFC_SECRET, at + 30000), at)).toBe(step + 1);
        expect(matchStep(RFC_SECRET, generateToken(RFC_SECRET, at - 60000), at)).toBeNull();
    });

    it("ignores spaces and refuses anything that is not six digits", () => {
        const at = 1700000000 * 1000;
        const code = generateToken(RFC_SECRET, at);
        expect(matchStep(RFC_SECRET, `${code.slice(0, 3)} ${code.slice(3)}`, at)).not.toBeNull();
        expect(matchStep(RFC_SECRET, "12345", at)).toBeNull();
        expect(matchStep(RFC_SECRET, 123456, at)).toBeNull();
        expect(matchStep("", code, at)).toBeNull();
    });

    it("writes the link authenticator apps read", () => {
        const uri = otpauthUri("ABC", "admin", "Dockge");
        expect(uri.startsWith("otpauth://totp/Dockge%3Aadmin?")).toBe(true);
        expect(uri).toContain("secret=ABC");
        expect(uri).toContain("digits=6");
        expect(uri).toContain("period=30");
    });
});

describe("account security", () => {
    afterEach(() => {
        delete process.env.DOCKGE_WEBAUTHN_ORIGIN;
        delete process.env.DOCKGE_WEBAUTHN_RP_ID;
    });

    it("asks for a code only when the authenticator is on", () => {
        expect(AccountSecurity.needsCode({ totp_enabled: 1 })).toBe(true);
        expect(AccountSecurity.needsCode({ totp_enabled: 0 })).toBe(false);
        expect(AccountSecurity.needsCode({})).toBe(false);
    });

    it("takes the passkey site from the browser's origin", () => {
        expect(resolveRelyingParty("https://dockge.example.com", "ignored", true)).toEqual({
            rpID: "dockge.example.com",
            origin: "https://dockge.example.com",
        });
        expect(resolveRelyingParty(undefined, "localhost:5001", false)).toEqual({
            rpID: "localhost",
            origin: "http://localhost:5001",
        });
    });

    it("lets the environment pin it", () => {
        process.env.DOCKGE_WEBAUTHN_ORIGIN = "https://pinned.example.com/";
        process.env.DOCKGE_WEBAUTHN_RP_ID = "example.com";
        expect(resolveRelyingParty("https://other.example.com", "x", true)).toEqual({
            rpID: "example.com",
            origin: "https://pinned.example.com",
        });
    });
});
