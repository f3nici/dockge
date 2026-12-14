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

import {
    DEFAULT_TRASH_RETENTION_DAYS,
    MAX_TRASH_RETENTION_DAYS,
    parseRetentionDays,
    parseTrashId,
    Trash,
    TRASH_DIR_NAME,
} from "../backend/trash";
import { ValidationError } from "../backend/util-server";

const DAY = 24 * 60 * 60 * 1000;
const T0 = 1_765_000_000_000;

let stacksDir : string;
let trash : Trash;

/** A stack folder with a compose file and some data beside it */
function makeStack(name : string) : string {
    const dir = path.join(stacksDir, name);
    fs.mkdirSync(path.join(dir, "data"), { recursive: true });
    fs.writeFileSync(path.join(dir, "compose.yaml"), "services:\n  web:\n    image: nginx\n");
    fs.writeFileSync(path.join(dir, "data", "db.sqlite"), "precious");
    return dir;
}

beforeEach(() => {
    stacksDir = fs.mkdtempSync(path.join(os.tmpdir(), "dockge-trash-"));
    trash = new Trash(stacksDir);
});

afterEach(() => {
    fs.rmSync(stacksDir, { recursive: true,
        force: true });
});

describe("parseRetentionDays", () => {
    it("defaults when nothing usable is stored", () => {
        for (const value of [ undefined, null, "", "abc", -1, NaN ]) {
            expect(parseRetentionDays(value)).toBe(DEFAULT_TRASH_RETENTION_DAYS);
        }
    });

    it("takes whole days, 0 included, and caps very long periods", () => {
        expect(parseRetentionDays(0)).toBe(0);
        expect(parseRetentionDays("7")).toBe(7);
        expect(parseRetentionDays(2.9)).toBe(2);
        expect(parseRetentionDays(1e9)).toBe(MAX_TRASH_RETENTION_DAYS);
    });
});

describe("parseTrashId", () => {
    it("reads the stack name and time back, even with -- in the name", () => {
        expect(parseTrashId(`web--${T0}`)).toEqual({ name: "web",
            deletedAt: T0 });
        expect(parseTrashId(`my--app--${T0}`)).toEqual({ name: "my--app",
            deletedAt: T0 });
    });

    it("rejects anything else, including path tricks", () => {
        for (const id of [ "web", `../web--${T0}`, `web--${T0}/..`, "web--12", "", `.trash--${T0}` ]) {
            expect(parseTrashId(id)).toBeNull();
        }
    });
});

describe("Trash", () => {
    it("moves a stack into the trash with its data and lists it", async () => {
        const dir = makeStack("web");
        const id = await trash.add(dir, "web", T0);

        expect(id).toBe(`web--${T0}`);
        expect(fs.existsSync(dir)).toBe(false);
        expect(fs.readFileSync(path.join(stacksDir, TRASH_DIR_NAME, id, "data", "db.sqlite"), "utf8")).toBe("precious");

        expect(await trash.list(30)).toEqual([
            { id,
                name: "web",
                deletedAt: T0,
                expiresAt: T0 + 30 * DAY },
        ]);
    });

    it("keeps two deletes of the same name apart, newest first", async () => {
        await trash.add(makeStack("web"), "web", T0);
        await trash.add(makeStack("web"), "web", T0);
        await trash.add(makeStack("db"), "db", T0 + 5000);

        const items = await trash.list(0);
        expect(items.map((i) => i.id)).toEqual([ `db--${T0 + 5000}`, `web--${T0 + 1}`, `web--${T0}` ]);
        expect(items.every((i) => i.expiresAt === null)).toBe(true);
    });

    it("lists nothing when there is no trash folder yet, and ignores strays", async () => {
        expect(await trash.list(30)).toEqual([]);
        fs.mkdirSync(path.join(stacksDir, TRASH_DIR_NAME, "not-an-entry"), { recursive: true });
        expect(await trash.list(30)).toEqual([]);
    });

    it("restores a stack under its own name", async () => {
        const id = await trash.add(makeStack("web"), "web", T0);

        expect(await trash.restore(id)).toBe("web");
        expect(fs.readFileSync(path.join(stacksDir, "web", "data", "db.sqlite"), "utf8")).toBe("precious");
        expect(await trash.list(30)).toEqual([]);
    });

    it("will not restore over a stack that took the name", async () => {
        const id = await trash.add(makeStack("web"), "web", T0);
        makeStack("web");

        await expect(trash.restore(id)).rejects.toBeInstanceOf(ValidationError);
        expect(fs.existsSync(path.join(stacksDir, TRASH_DIR_NAME, id))).toBe(true);
    });

    it("only acts on real trash entries", async () => {
        makeStack("web");
        await expect(trash.remove("web")).rejects.toBeInstanceOf(ValidationError);
        await expect(trash.restore(`../web--${T0}`)).rejects.toBeInstanceOf(ValidationError);
        await expect(trash.remove(`gone--${T0}`)).rejects.toBeInstanceOf(ValidationError);
        expect(fs.existsSync(path.join(stacksDir, "web"))).toBe(true);
    });

    it("removes one entry, or all of them", async () => {
        const a = await trash.add(makeStack("a"), "a", T0);
        await trash.add(makeStack("b"), "b", T0 + 1);
        await trash.add(makeStack("c"), "c", T0 + 2);

        await trash.remove(a);
        expect((await trash.list(0)).map((i) => i.name)).toEqual([ "c", "b" ]);

        expect(await trash.empty()).toBe(2);
        expect(await trash.list(0)).toEqual([]);
    });

    it("purges only what is past the retention period", async () => {
        await trash.add(makeStack("old"), "old", T0);
        await trash.add(makeStack("new"), "new", T0 + 20 * DAY);

        const removed = await trash.purgeExpired(30, T0 + 31 * DAY);
        expect(removed).toEqual([ `old--${T0}` ]);
        expect((await trash.list(30)).map((i) => i.name)).toEqual([ "new" ]);
    });

    it("never purges while the trash is off", async () => {
        await trash.add(makeStack("old"), "old", T0);
        expect(await trash.purgeExpired(0, T0 + 10_000 * DAY)).toEqual([]);
        expect(await trash.list(0)).toHaveLength(1);
    });

    it("stays out of the stack list's way: no stack can be named like the trash", () => {
        expect(/^[a-z0-9_-]+$/.test(TRASH_DIR_NAME)).toBe(false);
    });
});
