import { afterEach, describe, expect, it } from "vitest";
import { ACCESS_LEVELS, allows, isAccessLevel, restAccess } from "../backend/access";
import { envKeyAccess } from "../backend/api-keys";
import { mcpTools } from "../backend/mcp-tools";
import { DockgeServer } from "../backend/dockge-server";

afterEach(() => {
    delete process.env.DOCKGE_API_KEY_ACCESS;
});

describe("access levels", () => {
    it("include the ones before them and nothing after", () => {
        ACCESS_LEVELS.forEach((has, i) => {
            ACCESS_LEVELS.forEach((needs, j) => {
                expect(allows(has, needs)).toBe(i >= j);
            });
        });
    });

    it("are only the known ones", () => {
        expect(isAccessLevel("full")).toBe(true);
        for (const value of [ "Full", "", "root", true, undefined, null ]) {
            expect(isAccessLevel(value)).toBe(false);
        }
    });

    it("leave the environment's key full access, and give it read for a typo", () => {
        expect(envKeyAccess()).toBe("full");
        process.env.DOCKGE_API_KEY_ACCESS = " Operate ";
        expect(envKeyAccess()).toBe("operate");
        process.env.DOCKGE_API_KEY_ACCESS = "oprate";
        expect(envKeyAccess()).toBe("read");
    });
});

describe("REST access", () => {
    it("takes read for looking", () => {
        expect(restAccess("GET", "/scheduler")).toBe("read");
        expect(restAccess("HEAD", "/stacks")).toBe("read");
    });

    it("takes operate for the everyday actions", () => {
        for (const action of [ "update", "start", "stop", "restart", "check-updates" ]) {
            expect(restAccess("POST", `/stacks/web/${action}`)).toBe("operate");
        }
        expect(restAccess("PUT", "/stacks/web/auto-update")).toBe("operate");
        expect(restAccess("POST", "/stacks/web/stop/")).toBe("operate");
        expect(restAccess("POST", "/update-all")).toBe("operate");
        expect(restAccess("POST", "/scheduler/trigger")).toBe("operate");
    });

    it("takes full for pruning, the schedule and anything unknown", () => {
        for (const path of [ "/system/prune", "/SYSTEM/Prune/", "/scheduler", "/stacks/web/new-thing", "/stacks/a/b/stop" ]) {
            expect(restAccess("POST", path)).toBe("full");
            expect(restAccess("PUT", path)).toBe("full");
        }
    });
});

describe("MCP tools", () => {
    it("take operate when they change something, and read otherwise", () => {
        for (const tool of mcpTools({} as DockgeServer)) {
            expect(tool.access, tool.name).toBe(tool.annotations.readOnlyHint ? "read" : "operate");
        }
    });
});
