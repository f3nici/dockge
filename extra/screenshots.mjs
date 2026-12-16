// Screenshots for review: first-run setup, sign-in and a few screens, in light
// and dark, desktop and phone. Run by .github/workflows/screenshots.yml against
// a server on the runner:
//
//     node extra/screenshots.mjs http://localhost:5001 screenshots
//
// Needs the playwright package and Chromium, which the workflow installs. The
// theme is left on Auto and the device's scheme is emulated. Fails if a page
// throws.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const BASE = (process.argv[2] || "http://localhost:5001").replace(/\/$/, "");
const OUT = process.argv[3] || "screenshots";
const USER = "admin";
const PASS = "screenshots-only-password";
const SCREENS = {
    dashboard: "/",
    stack: "/compose/web",
    appearance: "/settings/appearance",
    security: "/settings/security",
};
const VIEWPORTS = {
    desktop: { viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1 },
    phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const errors = [];

// First run: the setup page, then create the account.
{
    const context = await browser.newContext({ ...VIEWPORTS.desktop, colorScheme: "light", reducedMotion: "reduce" });
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`setup: ${e.message}`));
    await page.goto(BASE + "/setup", { waitUntil: "networkidle" });
    await page.getByLabel("Username").fill(USER);
    await page.getByLabel("Password", { exact: true }).fill(PASS);
    await page.getByLabel("Repeat Password").fill(PASS);
    await page.screenshot({ path: join(OUT, "setup-light-desktop.png") });
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForURL((url) => !url.pathname.startsWith("/setup"));
    await context.close();
}

for (const theme of [ "light", "dark" ]) {
    for (const device of Object.keys(VIEWPORTS)) {
        const context = await browser.newContext({ ...VIEWPORTS[device], colorScheme: theme, reducedMotion: "reduce" });
        const page = await context.newPage();
        page.on("pageerror", (e) => errors.push(`${theme}/${device}: ${e.message}`));
        page.on("console", (m) => {
            if (m.type() === "error") {
                console.log(`console ${theme}/${device}: ${m.text()}`);
            }
        });

        await page.goto(BASE + "/", { waitUntil: "networkidle" });
        await page.getByLabel("Username").waitFor();
        await page.screenshot({ path: join(OUT, `login-${theme}-${device}.png`) });
        await page.getByLabel("Username").fill(USER);
        await page.getByLabel("Password", { exact: true }).fill(PASS);
        await page.getByRole("button", { name: "Sign in", exact: true }).click();
        await page.locator("#floatingInput").waitFor({ state: "detached" });

        for (const [ name, path ] of Object.entries(SCREENS)) {
            await page.goto(BASE + path, { waitUntil: "networkidle" });
            await page.waitForTimeout(500);
            await page.screenshot({ path: join(OUT, `${name}-${theme}-${device}.png`), fullPage: name !== "dashboard" });
        }
        await context.close();
    }
}
await browser.close();
if (errors.length) {
    console.error(errors.join("\n"));
    process.exit(1);
}
console.log("screenshots written to", OUT);
