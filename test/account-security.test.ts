import { describe, it, expect, vi, beforeEach } from "vitest";

// A table of rows behind just enough of knex for AccountSecurity
const tables : Record<string, Record<string, unknown>[]> = {};

vi.mock("redbean-node", () => ({
    R: {
        knex: (name : string) => {
            const rows = tables[name] ??= [];
            let filter : Record<string, unknown> = {};
            const matching = () => rows.filter((r) => Object.entries(filter).every(([ k, v ]) => r[k] === v));
            const query = {
                where(a : string | Record<string, unknown>, b? : unknown) {
                    filter = typeof a === "string" ? { ...filter,
                        [a]: b } : { ...filter,
                        ...a };
                    return query;
                },
                async first() {
                    return matching()[0];
                },
                async update(values : Record<string, unknown>) {
                    const hit = matching();
                    hit.forEach((r) => Object.assign(r, values));
                    return hit.length;
                },
            };
            return query;
        },
    },
}));

import { AccountSecurity } from "../backend/account-security";
import { generateToken } from "../backend/totp";

describe("authenticator code", () => {
    beforeEach(() => {
        tables.user = [{ id: 1,
            username: "admin",
            active: 1,
            totp_enabled: false }];
    });

    it("turns on only with a code from the app, and gives ten recovery codes", async () => {
        const { secret, uri } = await AccountSecurity.beginAuthenticator(1);
        expect(uri).toContain(`secret=${secret}`);
        expect(AccountSecurity.needsCode(tables.user[0])).toBe(false);

        await expect(AccountSecurity.confirmAuthenticator(1, "000000")).rejects.toThrow("authInvalidCode");

        const codes = await AccountSecurity.confirmAuthenticator(1, generateToken(secret));
        expect(codes).toHaveLength(10);
        expect(AccountSecurity.needsCode(tables.user[0])).toBe(true);
        expect(await AccountSecurity.authenticatorStatus(1)).toEqual({ enabled: true,
            recoveryCodesLeft: 10 });
    });

    it("refuses a code that was already used", async () => {
        const { secret } = await AccountSecurity.beginAuthenticator(1);
        // Turned on with the code before, so the current one is new
        await AccountSecurity.confirmAuthenticator(1, generateToken(secret, Date.now() - 30000));
        const code = generateToken(secret);
        expect(await AccountSecurity.verifyCode(1, code)).toBe(true);
        expect(await AccountSecurity.verifyCode(1, code)).toBe(false);
    });

    it("takes each recovery code once", async () => {
        const { secret } = await AccountSecurity.beginAuthenticator(1);
        const codes = await AccountSecurity.confirmAuthenticator(1, generateToken(secret));
        expect(await AccountSecurity.verifyCode(1, codes[3].toUpperCase())).toBe(true);
        expect(await AccountSecurity.verifyCode(1, codes[3])).toBe(false);
        expect((await AccountSecurity.authenticatorStatus(1)).recoveryCodesLeft).toBe(9);
    });

    it("turns off and forgets the secret", async () => {
        const { secret } = await AccountSecurity.beginAuthenticator(1);
        await AccountSecurity.confirmAuthenticator(1, generateToken(secret));
        await AccountSecurity.disableAuthenticator(1);
        expect(AccountSecurity.needsCode(tables.user[0])).toBe(false);
        expect(tables.user[0].totp_secret).toBeNull();
        expect(await AccountSecurity.verifyCode(1, generateToken(secret))).toBe(false);
    });
});
