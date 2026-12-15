/**
 * Which version an image really is.
 *
 * A stack usually runs `:latest` or a floating tag such as `:2`, which says
 * nothing about the version that was pulled. Two places can say more:
 *
 * - the labels the image was built with, which most images fill in with
 *   their version (read locally, so it costs nothing), and
 * - the registry: the other tags that point at exactly the image that was
 *   pulled, found by comparing manifest digests. That works the same for
 *   Docker Hub, GHCR or any other registry skopeo can read.
 */

/** Labels that hold an image's version, most trusted first */
const VERSION_LABELS = [
    "org.opencontainers.image.version",
    "org.label-schema.version",
    "build_version",
    "version",
    "VERSION",
];

/** How many registry tags are compared against the image at most */
export const MAX_TAGS_CHECKED = 40;

/** How many registry lookups run at once */
const CONCURRENCY = 4;

export interface ImageVersion {
    /** The image reference the service runs */
    image: string;
    /** The local image id */
    imageId: string;
    /** The version its labels give, or "" when they give none */
    version: string;
    /** The label the version was read from */
    versionLabel: string;
    /** When the image was built */
    created: string;
    /** The tags this image has locally */
    localTags: string[];
    /** The manifest digests this image was pulled by */
    digests: string[];
}

export interface ImageTagMatch {
    /** Registry tags that point at the very image the service runs */
    tags: string[];
    /** How many tags were compared */
    checked: number;
    /** How many version tags the repository has in all */
    total: number;
    /** False when the registry could not be asked (no skopeo, or rate limited) */
    available: boolean;
}

/** What the tag lookup needs from the registry, so tests can stand in for it */
export interface TagSource {
    listRemoteTags(repository: string): Promise<string[] | undefined>;
    remoteDigestOf(ref: string): Promise<string | undefined>;
}

/**
 * The version an image's labels give.
 * @param labels The image's labels
 * @returns The version and the label it came from, or blanks when none does
 */
export function versionFromLabels(labels: Record<string, string> | null | undefined): { version: string, label: string } {
    if (!labels) {
        return { version: "",
            label: "" };
    }

    for (const label of VERSION_LABELS) {
        let value = labels[label];
        if (typeof value !== "string") {
            continue;
        }

        // linuxserver.io images: "Linuxserver.io version:- 1.2.3-ls45 Build-date:- ..."
        const linuxserver = /version:-\s*(\S+)/.exec(value);
        if (linuxserver) {
            value = linuxserver[1];
        }

        value = value.trim();
        if (value && value !== "latest") {
            return { version: value,
                label };
        }
    }

    return { version: "",
        label: "" };
}

/**
 * Split an image reference into its repository, tag and digest. The registry
 * host stays on the repository, so the result can be handed back to skopeo.
 * @param ref Image reference, e.g. "ghcr.io/foo/bar:1.2@sha256:..."
 */
export function splitReference(ref: string): { repository: string, tag: string, digest: string } {
    let rest = ref.trim();
    let digest = "";

    const at = rest.indexOf("@");
    if (at >= 0) {
        digest = rest.substring(at + 1);
        rest = rest.substring(0, at);
    }

    let tag = "";
    // A colon is only a tag separator after the last slash, before that it is
    // a registry port
    const colon = rest.lastIndexOf(":");
    if (colon > rest.lastIndexOf("/")) {
        tag = rest.substring(colon + 1);
        rest = rest.substring(0, colon);
    }

    return {
        repository: rest,
        tag: tag || (digest ? "" : "latest"),
        digest,
    };
}

const VERSION_PREFIX = /^v?(\d+(?:\.\d+)*)/;

/**
 * The numbers a version tag starts with, e.g. [1, 2, 3] for "v1.2.3-alpine".
 * @param tag A tag
 * @returns The numbers, or null when the tag does not start with a version
 */
function versionNumbers(tag: string): number[] | null {
    const match = VERSION_PREFIX.exec(tag);
    return match ? match[1].split(".").map(Number) : null;
}

/**
 * What a tag has after its version, e.g. "-alpine" for "1.27-alpine". An
 * image is usually one of several variants, and the tags of its own variant
 * are the ones worth comparing first.
 * @param tag A tag
 */
export function tagVariant(tag: string): string {
    const match = VERSION_PREFIX.exec(tag);
    if (!match) {
        // "latest", "stable" and the like follow the plain variant
        return "";
    }
    return tag.substring(match[0].length);
}

/**
 * The registry tags worth comparing with the image, best first: version tags
 * of the image's own variant, newest version first, then the rest.
 * @param tags Every tag the repository has
 * @param currentTag The tag the service runs, which is left out
 * @param limit How many to return at most
 * @returns The tags to compare, and how many version tags there are in all
 */
export function candidateTags(tags: string[], currentTag: string, limit = MAX_TAGS_CHECKED): { tags: string[], total: number } {
    const variant = tagVariant(currentTag);

    const versions = tags.filter((tag) => {
        return tag !== currentTag
            && versionNumbers(tag) !== null
            // Signatures, attestations and SBOMs that some registries list as tags
            && !/\.(sig|att|sbom)$/.test(tag)
            && !tag.startsWith("sha256-");
    });

    versions.sort((a, b) => {
        const sameA = tagVariant(a) === variant ? 0 : 1;
        const sameB = tagVariant(b) === variant ? 0 : 1;
        if (sameA !== sameB) {
            return sameA - sameB;
        }

        const na = versionNumbers(a)!;
        const nb = versionNumbers(b)!;
        for (let i = 0; i < Math.max(na.length, nb.length); i++) {
            // A missing part sorts first, so "1.2.3" comes before "1.2" and
            // the most exact tag is the one shown first
            const diff = (nb[i] ?? -1) - (na[i] ?? -1);
            if (diff !== 0) {
                return diff;
            }
        }

        return a < b ? 1 : a > b ? -1 : 0;
    });

    return {
        tags: versions.slice(0, limit),
        total: versions.length,
    };
}

/**
 * The manifest digests out of an image's RepoDigests.
 * @param repoDigests e.g. ["nginx@sha256:abc"]
 */
export function digestsOf(repoDigests: unknown): string[] {
    if (!Array.isArray(repoDigests)) {
        return [];
    }

    const digests = new Set<string>();
    for (const entry of repoDigests) {
        if (typeof entry === "string" && entry.includes("@")) {
            digests.add(entry.substring(entry.indexOf("@") + 1));
        }
    }
    return [ ...digests ];
}

/**
 * Read what `docker image inspect` says about an image.
 * @param image The reference the service runs
 * @param inspect The image inspect output for it, parsed
 */
export function imageVersionFromInspect(image: string, inspect: Record<string, unknown>): ImageVersion {
    const config = (inspect.Config ?? {}) as { Labels?: Record<string, string> | null };
    const { version, label } = versionFromLabels(config.Labels);

    return {
        image,
        imageId: typeof inspect.Id === "string" ? inspect.Id : "",
        version,
        versionLabel: label,
        created: typeof inspect.Created === "string" ? inspect.Created : "",
        localTags: Array.isArray(inspect.RepoTags) ? inspect.RepoTags.filter((t) => typeof t === "string") : [],
        digests: digestsOf(inspect.RepoDigests),
    };
}

/**
 * Find the registry tags that point at the very image the service runs.
 * @param image The reference the service runs
 * @param digests The manifest digests the local image was pulled by
 * @param source The registry
 * @param limit How many tags to compare at most
 */
export async function findMatchingTags(image: string, digests: string[], source: TagSource, limit = MAX_TAGS_CHECKED): Promise<ImageTagMatch> {
    const { repository, tag } = splitReference(image);

    // A locally built image has no manifest digest to compare against
    if (digests.length === 0) {
        return { tags: [],
            checked: 0,
            total: 0,
            available: true };
    }

    const allTags = await source.listRemoteTags(repository);
    if (allTags === undefined) {
        return { tags: [],
            checked: 0,
            total: 0,
            available: false };
    }

    const candidates = candidateTags(allTags, tag, limit);
    const wanted = new Set(digests);
    const matches = new Set<string>();
    let checked = 0;
    let available = true;

    const queue = [ ...candidates.tags ];
    const worker = async () => {
        for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
            const digest = await source.remoteDigestOf(`${repository}:${next}`);
            if (digest === undefined) {
                // Rate limited part way through: stop asking, keep what was found
                available = false;
                queue.length = 0;
                return;
            }
            checked++;
            if (wanted.has(digest)) {
                matches.add(next);
            }
        }
    };

    await Promise.all(Array.from({ length: CONCURRENCY }, worker));

    return {
        // In the order they were ranked, so the most exact version comes first
        tags: candidates.tags.filter((t) => matches.has(t)),
        checked,
        total: candidates.total,
        available: available || matches.size > 0,
    };
}
