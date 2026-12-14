import { describe, it, expect } from "vitest";
import {
    candidateTags,
    digestsOf,
    findMatchingTags,
    imageVersionFromInspect,
    splitReference,
    TagSource,
    tagVariant,
    versionFromLabels,
} from "../backend/image-version";

describe("versionFromLabels", () => {
    it("prefers the OCI version label", () => {
        expect(versionFromLabels({
            "org.opencontainers.image.version": "1.27.3",
            "version": "other",
        })).toEqual({ version: "1.27.3",
            label: "org.opencontainers.image.version" });
    });

    it("reads linuxserver.io build_version", () => {
        expect(versionFromLabels({
            build_version: "Linuxserver.io version:- 10.10.3-ls45 Build-date:- 2026-12-01",
        })).toEqual({ version: "10.10.3-ls45",
            label: "build_version" });
    });

    it("skips empty and latest values and gives blanks when nothing fits", () => {
        expect(versionFromLabels({ "org.opencontainers.image.version": "latest",
            "version": "2.0" }).version).toBe("2.0");
        expect(versionFromLabels({ "org.opencontainers.image.version": " " })).toEqual({ version: "",
            label: "" });
        expect(versionFromLabels(null)).toEqual({ version: "",
            label: "" });
    });
});

describe("splitReference", () => {
    it("splits repository, tag and digest, keeping the registry and port", () => {
        expect(splitReference("nginx")).toEqual({ repository: "nginx",
            tag: "latest",
            digest: "" });
        expect(splitReference("ghcr.io/foo/bar:1.2")).toEqual({ repository: "ghcr.io/foo/bar",
            tag: "1.2",
            digest: "" });
        expect(splitReference("registry:5000/app")).toEqual({ repository: "registry:5000/app",
            tag: "latest",
            digest: "" });
        expect(splitReference("app:1@sha256:abc")).toEqual({ repository: "app",
            tag: "1",
            digest: "sha256:abc" });
        expect(splitReference("app@sha256:abc")).toEqual({ repository: "app",
            tag: "",
            digest: "sha256:abc" });
    });
});

describe("candidateTags", () => {
    it("ranks the running variant first, newest and most exact first", () => {
        const tags = [ "latest", "1.26-alpine", "1.27", "1.27.3", "1.27-alpine", "1.27.3-alpine", "v1.28.0", "mainline", "sha256-abc.sig", "1.27.3.sig" ];
        expect(tagVariant("1.27-alpine")).toBe("-alpine");
        expect(candidateTags(tags, "latest").tags).toEqual([ "v1.28.0", "1.27.3", "1.27", "1.27.3-alpine", "1.27-alpine", "1.26-alpine" ]);
        expect(candidateTags(tags, "1.27-alpine").tags).toEqual([ "1.27.3-alpine", "1.26-alpine", "v1.28.0", "1.27.3", "1.27" ]);
    });

    it("caps how many it returns but counts them all", () => {
        const tags = Array.from({ length: 100 }, (_, i) => `1.${i}`);
        const result = candidateTags(tags, "latest", 10);
        expect(result.tags).toHaveLength(10);
        expect(result.tags[0]).toBe("1.99");
        expect(result.total).toBe(100);
    });
});

describe("imageVersionFromInspect", () => {
    it("reads labels, tags and digests from docker image inspect", () => {
        expect(digestsOf([ "nginx@sha256:aaa", "docker.io/library/nginx@sha256:aaa", "bad", 4 ])).toEqual([ "sha256:aaa" ]);
        expect(imageVersionFromInspect("nginx:latest", {
            Id: "sha256:id",
            Created: "2026-12-01T00:00:00Z",
            RepoTags: [ "nginx:latest" ],
            RepoDigests: [ "nginx@sha256:aaa" ],
            Config: { Labels: { "org.opencontainers.image.version": "1.27.3" } },
        })).toEqual({
            image: "nginx:latest",
            imageId: "sha256:id",
            version: "1.27.3",
            versionLabel: "org.opencontainers.image.version",
            created: "2026-12-01T00:00:00Z",
            localTags: [ "nginx:latest" ],
            digests: [ "sha256:aaa" ],
        });
    });

    it("copes with an image that has no labels", () => {
        const v = imageVersionFromInspect("local/app", { Config: { Labels: null } });
        expect(v.version).toBe("");
        expect(v.digests).toEqual([]);
    });
});

/** A registry that answers from a table, and records what it was asked */
function fakeRegistry(tags : string[] | undefined, digests : Record<string, string | undefined>) {
    const asked : string[] = [];
    const source : TagSource = {
        async listRemoteTags() {
            return tags;
        },
        async remoteDigestOf(ref) {
            asked.push(ref);
            return ref in digests ? digests[ref] : "sha256:other";
        },
    };
    return { source,
        asked };
}

describe("findMatchingTags", () => {
    it("finds every tag that points at the running image", async () => {
        const { source, asked } = fakeRegistry([ "latest", "1.27.3", "1.27", "1", "1.26.0" ], {
            "ghcr.io/x/app:1.27.3": "sha256:aaa",
            "ghcr.io/x/app:1.27": "sha256:aaa",
            "ghcr.io/x/app:1": "sha256:aaa",
        });

        const result = await findMatchingTags("ghcr.io/x/app:latest", [ "sha256:aaa" ], source);
        expect(result).toEqual({ tags: [ "1.27.3", "1.27", "1" ],
            checked: 4,
            total: 4,
            available: true });
        expect(asked).not.toContain("ghcr.io/x/app:latest");
    });

    it("does not ask the registry for a locally built image", async () => {
        const { source, asked } = fakeRegistry([ "1.0" ], {});
        expect(await findMatchingTags("local/app", [], source)).toEqual({ tags: [],
            checked: 0,
            total: 0,
            available: true });
        expect(asked).toEqual([]);
    });

    it("says so when the registry cannot be asked", async () => {
        const { source } = fakeRegistry(undefined, {});
        expect((await findMatchingTags("app", [ "sha256:aaa" ], source)).available).toBe(false);
    });

    it("stops when rate limited part way through", async () => {
        const tags = Array.from({ length: 20 }, (_, i) => `1.${i}`);
        const digests : Record<string, string | undefined> = {};
        for (const tag of tags) {
            digests[`app:${tag}`] = undefined;
        }
        const { source, asked } = fakeRegistry(tags, digests);

        const result = await findMatchingTags("app", [ "sha256:aaa" ], source);
        expect(result.available).toBe(false);
        expect(result.checked).toBe(0);
        // Each of the parallel lookups stops at its first refusal
        expect(asked.length).toBeLessThanOrEqual(4);
    });
});
