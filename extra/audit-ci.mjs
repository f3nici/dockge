// Fails when a runtime dependency has a high or critical advisory, like
// `npm audit --omit=dev --audit-level=high`, except for the advisories listed
// in ALLOWED below. npm audit has no way to ignore a single advisory itself.
//
// Uses only Node built-ins: the CI audit job does not run `npm ci`.
import { spawnSync } from "node:child_process";

// Every entry needs a reason it cannot be reached, and should be removed as
// soon as a fixed version is published.
const ALLOWED = {};

// Copies of a package, by their path in node_modules, whose advisories are
// allowed whatever their id. Each needs a reason it cannot be reached. An
// advisory is still blocking if any other copy of the package is affected.
const ALLOWED_NODES = {
    // tar 8 dropped the stream form of tar.extract() that node-pre-gyp uses to
    // unpack the prebuilt @louislam/sqlite3 binary, so node-pre-gyp keeps tar 7
    // (see "overrides" in package.json). It only runs at install time, on the
    // sqlite3 release archive fetched over HTTPS. Dockge never loads it, and
    // every other copy of tar is 8.x.
    "node_modules/@mapbox/node-pre-gyp/node_modules/tar":
        "install-time only, unpacks the sqlite3 prebuilt binary",
};

const FAIL_LEVELS = new Set([ "high", "critical" ]);

const result = spawnSync("npm", [ "audit", "--omit=dev", "--json" ], {
    encoding: "utf8",
    shell: process.platform === "win32",
});

let report;
try {
    report = JSON.parse(result.stdout);
} catch (e) {
    console.error("Could not parse npm audit output");
    console.error(result.stdout || result.stderr);
    process.exit(2);
}

if (report.error) {
    console.error("npm audit failed:", report.error.summary || report.error);
    process.exit(2);
}

// Each package lists the advisories against it as objects in `via`; strings in
// `via` only name the vulnerable dependency it pulls in, so skip those.
const blocking = new Map();
const allowed = new Map();
for (const [ name, vuln ] of Object.entries(report.vulnerabilities || {})) {
    for (const via of vuln.via) {
        if (typeof via !== "object" || !FAIL_LEVELS.has(via.severity)) {
            continue;
        }
        const id = via.url.split("/").pop();
        const line = `${via.severity.padEnd(8)} ${name}  ${via.title}  ${via.url}`;
        const nodes = vuln.nodes || [];
        const nodeReason = nodes.length > 0 && nodes.every((n) => ALLOWED_NODES[n])
            ? ALLOWED_NODES[nodes[0]]
            : undefined;
        const reason = ALLOWED[id] || nodeReason;
        if (reason) {
            allowed.set(id, { line,
                reason });
        } else {
            blocking.set(id, line);
        }
    }
}

for (const { line, reason } of allowed.values()) {
    console.log(`allowed  ${line}\n         (${reason})`);
}

const unused = Object.keys(ALLOWED).filter((id) => !allowed.has(id));
const reported = new Set(Object.values(report.vulnerabilities || {}).flatMap((v) => v.nodes || []));
for (const node of Object.keys(ALLOWED_NODES).filter((n) => !reported.has(n))) {
    unused.push(node);
}
for (const id of unused) {
    console.log(`note: ${id} is allowed but no longer reported; remove it from ALLOWED`);
}

if (blocking.size > 0) {
    console.error(`\n${blocking.size} high or critical advisories in runtime dependencies:`);
    for (const line of blocking.values()) {
        console.error(`  ${line}`);
    }
    console.error("\nRun `npm audit --omit=dev` for details.");
    process.exit(1);
}

console.log("No blocking advisories in runtime dependencies.");
