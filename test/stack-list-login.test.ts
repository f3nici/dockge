import { describe, it, expect, afterEach, vi } from "vitest";

vi.mock("../backend/log", () => ({
    log: {
        info: vi.fn(),
        warn: vi.fn(),
        error: vi.fn(),
        debug: vi.fn(),
    },
}));

import { Stack } from "../backend/stack";
import { DockgeServer } from "../backend/dockge-server";

describe("the stack list after a login", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    const login = async (cached : boolean) => {
        vi.spyOn(Stack, "hasCachedList", "get").mockReturnValue(cached);
        const events : string[] = [];
        const server = {
            sendStackList: async (useCache = false) => {
                const name = useCache ? "cached" : "fresh";
                events.push(`${name} start`);
                await new Promise((resolve) => setTimeout(resolve, useCache ? 10 : 1));
                events.push(`${name} sent`);
            },
        };
        await DockgeServer.prototype.sendStackListAfterLogin.call(server as never);
        return events;
    };

    it("is the cached one first, and never after the fresh one", async () => {
        expect(await login(true)).toEqual([
            "cached start",
            "cached sent",
            "fresh start",
            "fresh sent",
        ]);
    });

    it("is scanned only once when nothing is cached", async () => {
        expect(await login(false)).toEqual([ "fresh start", "fresh sent" ]);
    });
});
