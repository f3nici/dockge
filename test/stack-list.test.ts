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

vi.mock("promisify-child-process", () => ({
    default: {
        spawn: vi.fn(),
    },
}));

import childProcessAsync from "promisify-child-process";
import { Stack, STACK_SCAN_CONCURRENCY } from "../backend/stack";
import { DockgeServer } from "../backend/dockge-server";

describe("scanning the stacks directory", () => {
    const names = Array.from({ length: 20 }, (_, i) => `stack-${String(i).padStart(2, "0")}`);
    let stacksDir : string;
    let server : DockgeServer;
    let active : number;
    let mostActive : number;

    beforeEach(() => {
        stacksDir = fs.mkdtempSync(path.join(os.tmpdir(), "dockge-list-"));
        for (const name of names) {
            fs.mkdirSync(path.join(stacksDir, name));
            fs.writeFileSync(path.join(stacksDir, name, "compose.yaml"), "services:\n  web:\n    image: nginx\n");
        }
        server = { stacksDir } as DockgeServer;
        active = 0;
        mostActive = 0;

        vi.mocked(childProcessAsync.spawn).mockImplementation((async (_command : string, args : string[]) => {
            if (args.includes("ls")) {
                return { stdout: "[]" };
            }
            active++;
            mostActive = Math.max(mostActive, active);
            // Later calls finish sooner, so finishing order is not directory order
            await new Promise((resolve) => setTimeout(resolve, 20 - active * 2));
            active--;
            return { stdout: "" };
        }) as never);
    });

    afterEach(() => {
        vi.restoreAllMocks();
        fs.rmSync(stacksDir, {
            recursive: true,
            force: true,
        });
    });

    it("reads several stacks at once, up to the limit", async () => {
        await Stack.getStackList(server);

        expect(mostActive).toBe(STACK_SCAN_CONCURRENCY);
    });

    it("lists every stack, in directory order", async () => {
        const list = await Stack.getStackList(server);

        expect([ ...list.keys() ]).toEqual(fs.readdirSync(stacksDir));
        expect([ ...list.keys() ].sort()).toEqual(names);
    });

    it("leaves out only the stack that cannot be read", async () => {
        const getStack = Stack.getStack.bind(Stack);
        vi.spyOn(Stack, "getStack").mockImplementation(async (s, name, useCache) => {
            if (name === "stack-03") {
                throw new Error("unreadable");
            }
            return getStack(s, name, useCache);
        });

        const list = await Stack.getStackList(server);

        expect([ ...list.keys() ].sort()).toEqual(names.filter((name) => name !== "stack-03"));
    });
});
