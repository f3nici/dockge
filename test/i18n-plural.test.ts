import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createI18n } from "vue-i18n";
import en from "../frontend/src/lang/en.json";

// vue-i18n 11 dropped $tc and tc. A template that still calls $tc throws as it
// renders, which blanked the stack page as soon as a container card was drawn.
const FRONTEND = join(__dirname, "..", "frontend", "src");

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((name) => {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) {
            return sourceFiles(path);
        }
        return /\.(vue|ts|js)$/.test(name) ? [ path ] : [];
    });
}

describe("frontend translations", () => {
    it("never calls tc or $tc, which vue-i18n 11 removed", () => {
        const offenders = sourceFiles(FRONTEND).filter((file) => {
            return /\$tc\s*\(|\btc\s*\(/.test(readFileSync(file, "utf8"));
        });
        expect(offenders).toEqual([]);
    });

    it("pluralizes through t with a count, as the components now do", () => {
        const i18n = createI18n({
            locale: "en",
            messages: { en },
        });
        const t = i18n.global.t as (key: string, plural: number) => string;
        expect(t("stack", 1)).toBe("Stack");
        expect(t("stack", 2)).toBe("Stacks");
        expect(t("port", 2)).toBe("Ports");
        expect(t("environmentVariable", 2)).toBe("Environment Variables");
        expect("tc" in i18n.global).toBe(false);
    });
});
