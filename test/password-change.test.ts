import { describe, it, expect, vi } from "vitest";

// Only the UPDATE matters here, so redbean is stubbed
const { exec } = vi.hoisted(() => {
    return { exec: vi.fn() };
});

vi.mock("redbean-node", () => {
    return { R: { exec } };
});

import jwt from "jsonwebtoken";
import { User } from "../backend/models/user";
import { shake256, SHAKE256_LENGTH } from "../backend/password-hash";

const SECRET = "test-secret";

/**
 * A User without going through redbean's bean machinery.
 * @returns A bean-shaped object carrying the model's methods
 */
function makeUser() {
    const user = Object.create(User.prototype);
    user.id = 3;
    user.username = "admin";
    user.password = "$2a$10$previoushash";
    return user;
}

/**
 * What loginByToken checks: the token's "h" claim against the stored hash.
 * @param token The token a browser holds
 * @param user The user as stored now
 * @returns Whether the token still signs in
 */
function tokenStillValid(token : string, user : User) : boolean {
    const decoded = jwt.verify(token, SECRET) as { h : string };
    return decoded.h === shake256(user.password, SHAKE256_LENGTH);
}

describe("changing the password", () => {
    // Other browsers are disconnected and then try their token again
    it("stops every token issued before it from signing in", async () => {
        const user = makeUser();
        const otherBrowser = User.createJWT(user, SECRET);
        expect(tokenStillValid(otherBrowser, user)).toBe(true);

        await user.resetPassword("a new password 42");

        expect(tokenStillValid(otherBrowser, user)).toBe(false);
    });

    // The browser that changed it is handed a new token, so its own next
    // reconnect does not sign it out
    it("gives a token that matches the new password", async () => {
        const user = makeUser();
        await user.resetPassword("a new password 42");

        const fresh = User.createJWT(user, SECRET);
        expect(tokenStillValid(fresh, user)).toBe(true);
    });
});
