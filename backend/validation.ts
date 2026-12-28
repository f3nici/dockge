import { passwordStrength } from "check-password-strength";
import { ValidationError } from "./util-server";

/** Longest username, the size of the user table's column */
export const MAX_USERNAME_LENGTH = 255;

/**
 * Longest new password. Far past anything typed or kept in a password
 * manager, and short enough that hashing it costs nothing.
 */
export const MAX_PASSWORD_LENGTH = 1024;

/** Longest agent (endpoint) name */
export const MAX_AGENT_NAME_LENGTH = 255;

/** Longest agent URL */
export const MAX_AGENT_URL_LENGTH = 2048;

/** Longest stack tag, and the most tags one stack may have */
export const MAX_TAG_LENGTH = 64;
export const MAX_TAGS = 50;

/**
 * The length of a string in characters, so an emoji counts as one rather
 * than as the two UTF-16 units it takes.
 * @param value The text
 * @returns How many characters it has
 */
export function characterCount(value : string) : number {
    return [ ...value ].length;
}

/**
 * Trim a text field and check it is there and not too long.
 * @param value What the client sent
 * @param label The field's name, for the message
 * @param max The most characters allowed
 * @param required Whether an empty value is refused
 * @returns The trimmed text
 * @throws ValidationError in plain words when it does not fit
 */
export function cleanText(value : unknown, label : string, max : number, required = true) : string {
    if (value === undefined || value === null) {
        value = "";
    }

    if (typeof value !== "string") {
        throw new ValidationError(`${label} must be text`);
    }

    const trimmed = value.trim();

    if (required && trimmed === "") {
        throw new ValidationError(`${label} can't be empty`);
    }

    if (characterCount(trimmed) > max) {
        throw new ValidationError(`${label} can't be longer than ${max} characters`);
    }

    return trimmed;
}

/**
 * Check a new password. It is never trimmed: spaces are part of it as typed.
 * @param value What the client sent
 * @returns The password, unchanged
 * @throws ValidationError in plain words when it cannot be used
 */
export function checkNewPassword(value : unknown) : string {
    if (value === undefined || value === null || value === "") {
        throw new ValidationError("Password can't be empty");
    }

    if (typeof value !== "string") {
        throw new ValidationError("Password must be text");
    }

    if (value.trim() === "") {
        throw new ValidationError("Password can't be only spaces");
    }

    if (value.length > MAX_PASSWORD_LENGTH) {
        throw new ValidationError(`Password can't be longer than ${MAX_PASSWORD_LENGTH} characters`);
    }

    if (passwordStrength(value).value === "Too weak") {
        throw new ValidationError("Password is too weak. It should contain alphabetic and numeric characters. It must be at least 6 characters in length.");
    }

    return value;
}

/**
 * Check a stack's tags: each trimmed, blanks dropped, repeats dropped.
 * @param tags What the client sent
 * @returns The tags to keep
 * @throws ValidationError in plain words when they do not fit
 */
export function cleanTags(tags : unknown) : string[] {
    if (!Array.isArray(tags)) {
        throw new ValidationError("Tags must be an array");
    }

    const result : string[] = [];
    for (const tag of tags) {
        const cleaned = cleanText(tag, "A tag", MAX_TAG_LENGTH, false);
        if (cleaned !== "" && !result.includes(cleaned)) {
            result.push(cleaned);
        }
    }

    if (result.length > MAX_TAGS) {
        throw new ValidationError(`A stack can't have more than ${MAX_TAGS} tags`);
    }

    return result;
}
