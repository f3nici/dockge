import { describe, it, expect } from "vitest";
import {
    characterCount,
    checkNewPassword,
    cleanTags,
    cleanText,
    MAX_PASSWORD_LENGTH,
    MAX_TAG_LENGTH,
    MAX_TAGS,
    MAX_USERNAME_LENGTH,
} from "../backend/validation";
import { ValidationError } from "../backend/util-server";

describe("cleanText", () => {
    it("trims what it keeps", () => {
        expect(cleanText("  admin  ", "Username", MAX_USERNAME_LENGTH)).toBe("admin");
    });

    it("refuses empty and whitespace-only text in plain words", () => {
        expect(() => cleanText("", "Username", MAX_USERNAME_LENGTH)).toThrow("Username can't be empty");
        expect(() => cleanText(" \t\n ", "Username", MAX_USERNAME_LENGTH)).toThrow("Username can't be empty");
        expect(() => cleanText(undefined, "Username", MAX_USERNAME_LENGTH)).toThrow(ValidationError);
    });

    it("allows empty text when the field is optional", () => {
        expect(cleanText("   ", "Friendly name", 255, false)).toBe("");
        expect(cleanText(undefined, "Friendly name", 255, false)).toBe("");
    });

    it("refuses anything that is not text", () => {
        expect(() => cleanText(42, "Username", MAX_USERNAME_LENGTH)).toThrow("Username must be text");
        expect(() => cleanText({}, "Username", MAX_USERNAME_LENGTH)).toThrow(ValidationError);
    });

    it("keeps emoji and non-Latin names as typed", () => {
        expect(cleanText("🐳 docker", "Username", MAX_USERNAME_LENGTH)).toBe("🐳 docker");
        expect(cleanText("سيباستيان", "Username", MAX_USERNAME_LENGTH)).toBe("سيباستيان");
        expect(cleanText("セバスチャン", "Username", MAX_USERNAME_LENGTH)).toBe("セバスチャン");
    });

    it("caps the length, counting an emoji as one character", () => {
        expect(cleanText("a".repeat(MAX_USERNAME_LENGTH), "Username", MAX_USERNAME_LENGTH)).toHaveLength(MAX_USERNAME_LENGTH);
        expect(() => cleanText("a".repeat(MAX_USERNAME_LENGTH + 1), "Username", MAX_USERNAME_LENGTH))
            .toThrow(`Username can't be longer than ${MAX_USERNAME_LENGTH} characters`);

        const emoji = "🐳".repeat(MAX_USERNAME_LENGTH);
        expect(characterCount(emoji)).toBe(MAX_USERNAME_LENGTH);
        expect(cleanText(emoji, "Username", MAX_USERNAME_LENGTH)).toBe(emoji);
    });

    it("refuses a 5,000 word note in a name field", () => {
        const note = "word ".repeat(5000);
        expect(() => cleanText(note, "Friendly name", 255, false)).toThrow(ValidationError);
    });
});

describe("checkNewPassword", () => {
    it("keeps spaces inside and around a password", () => {
        expect(checkNewPassword(" pass word 12 ")).toBe(" pass word 12 ");
    });

    it("refuses a password of only spaces", () => {
        expect(() => checkNewPassword("            ")).toThrow("Password can't be only spaces");
        expect(() => checkNewPassword("\t \n")).toThrow("Password can't be only spaces");
    });

    it("refuses an empty or non-string password", () => {
        expect(() => checkNewPassword("")).toThrow("Password can't be empty");
        expect(() => checkNewPassword(undefined)).toThrow("Password can't be empty");
        expect(() => checkNewPassword(123456)).toThrow("Password must be text");
    });

    it("still refuses a weak password", () => {
        expect(() => checkNewPassword("abc")).toThrow("Password is too weak");
    });

    it("caps the length", () => {
        const long = "a1".repeat(MAX_PASSWORD_LENGTH);
        expect(() => checkNewPassword(long)).toThrow(`Password can't be longer than ${MAX_PASSWORD_LENGTH} characters`);
        expect(checkNewPassword("a1".repeat(MAX_PASSWORD_LENGTH / 2))).toHaveLength(MAX_PASSWORD_LENGTH);
    });

    it("accepts an emoji password", () => {
        expect(checkNewPassword("🐳🐳🐳 abc123")).toBe("🐳🐳🐳 abc123");
    });
});

describe("cleanTags", () => {
    it("trims, drops blanks and drops repeats", () => {
        expect(cleanTags([ " web ", "", "   ", "web", "媒体" ])).toEqual([ "web", "媒体" ]);
    });

    it("refuses a tag that is too long", () => {
        expect(() => cleanTags([ "x".repeat(MAX_TAG_LENGTH + 1) ])).toThrow(`A tag can't be longer than ${MAX_TAG_LENGTH} characters`);
    });

    it("refuses too many tags", () => {
        const many = Array.from({ length: MAX_TAGS + 1 }, (_, i) => `tag${i}`);
        expect(() => cleanTags(many)).toThrow(`A stack can't have more than ${MAX_TAGS} tags`);
    });

    it("refuses something that is not a list of text", () => {
        expect(() => cleanTags("web")).toThrow("Tags must be an array");
        expect(() => cleanTags([ 1 ])).toThrow("A tag must be text");
    });
});
