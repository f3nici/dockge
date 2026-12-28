import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

vi.mock("../backend/log", () => ({
    log: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

import { Stack, STALE_EDIT_MESSAGE } from "../backend/stack";
import { DockgeServer } from "../backend/dockge-server";

describe("stack revision", () => {
    let stacksDir : string;
    let server : DockgeServer;

    const stackDir = () => path.join(stacksDir, "demo");
    const write = (name : string, content : string) => fs.writeFileSync(path.join(stackDir(), name), content);
    const read = (name : string) => fs.readFileSync(path.join(stackDir(), name), "utf-8");
    const stack = () => new Stack(server, "demo");

    beforeEach(() => {
        stacksDir = fs.mkdtempSync(path.join(os.tmpdir(), "dockge-revision-"));
        fs.mkdirSync(stackDir());
        write("compose.yaml", "services:\n  web:\n    image: nginx\n");
        write(".env", "PORT=80\n");

        server = { stacksDir } as DockgeServer;
        Stack.invalidateCache("demo");
    });

    afterEach(() => {
        fs.rmSync(stacksDir, {
            recursive: true,
            force: true,
        });
    });

    it("is the same for the same files and changes with any of them", () => {
        const base = Stack.revisionOf("a", "b", "c");

        expect(Stack.revisionOf("a", "b", "c")).toBe(base);
        expect(Stack.revisionOf("a2", "b", "c")).not.toBe(base);
        expect(Stack.revisionOf("a", "b2", "c")).not.toBe(base);
        expect(Stack.revisionOf("a", "b", "c2")).not.toBe(base);

        // Moving text from one file to the next is a change too
        expect(Stack.revisionOf("ab", "", "c")).not.toBe(Stack.revisionOf("a", "b", "c"));
    });

    it("is read from the files on disk", () => {
        expect(stack().revision).toBe(Stack.revisionOf("services:\n  web:\n    image: nginx\n", "PORT=80\n", ""));
    });

    // The second browser loaded the stack, then the first saved over it
    it("refuses a save from a page that loaded an older copy", async () => {
        const loaded = stack().revision;
        write("compose.yaml", "services:\n  web:\n    image: nginx:1.27\n");

        const stale = new Stack(server, "demo", "services:\n  web:\n    image: httpd\n", "PORT=80\n");
        await expect(stale.save(false, loaded)).rejects.toThrow(STALE_EDIT_MESSAGE);

        // The first browser's save is still there
        expect(read("compose.yaml")).toContain("nginx:1.27");
    });

    it("counts an edit to the .env as a change", async () => {
        const loaded = stack().revision;
        write(".env", "PORT=8080\n");

        const stale = new Stack(server, "demo", "services:\n  web:\n    image: nginx\n", "PORT=80\n");
        await expect(stale.save(false, loaded)).rejects.toThrow(STALE_EDIT_MESSAGE);
        expect(read(".env")).toBe("PORT=8080\n");
    });

    it("writes the override when the page is current, and gives the new revision", async () => {
        const loaded = stack().revision;

        const next = await stack().saveComposeOverride("services:\n  web:\n    ports:\n      - 8080:80\n", loaded);

        expect(read("compose.override.yaml")).toContain("8080:80");
        expect(next).toBe(stack().revision);
        expect(next).not.toBe(loaded);
    });

    it("refuses an override from a stale page and leaves the file alone", async () => {
        write("compose.override.yaml", "services:\n  web:\n    ports:\n      - 9000:80\n");
        const loaded = Stack.revisionOf("services:\n  web:\n    image: nginx\n", "PORT=80\n", "");

        await expect(stack().saveComposeOverride("services: {}\n", loaded)).rejects.toThrow(STALE_EDIT_MESSAGE);
        expect(read("compose.override.yaml")).toContain("9000:80");
    });

    // The API, the MCP tools and older browsers send none
    it("checks nothing when no revision is sent", async () => {
        write("compose.yaml", "services:\n  web:\n    image: nginx:1.27\n");

        await stack().saveComposeOverride("services:\n  web:\n    ports:\n      - 8080:80\n");
        expect(read("compose.override.yaml")).toContain("8080:80");
    });
});
