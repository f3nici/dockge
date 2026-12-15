# 10. Decisions

Decisions for this fork. Upstream's own design is not repeated here.

| # | Decision | Notes |
| --- | --- | --- |
| D1 | Adopt the Fenici build standard ([STANDARDS.md](../STANDARDS.md)), 15 Dec 2026 | Where this file and STANDARDS.md disagree on an area the standard covers, the standard wins, except for the exceptions below. |
| D2 | Stack stays upstream's: Vue 3 + Bootstrap, socket.io, knex, ESLint `.eslintrc.cjs` | STANDARDS.md §1 names Dockge as an exception, so upstream merges stay easy. No Tailwind, Drizzle, flat config or Prettier. |
| D3 | Licence stays MIT, Fenici's changes MIT too | STANDARDS.md §8. Image label `org.opencontainers.image.licenses=MIT`. |
| D4 | The container runs as root | Exception to STANDARDS.md §6. Dockge drives the host's Docker socket, whose group id differs from host to host, and writes into stack folders that other containers' files live in, so a fixed non-root user (or a chown at start) would break existing installs. Anyone who wants it can run the image with `user:` and `group_add`. |
| D5 | `compose.yaml` keeps its name; `docker-compose.build.yml` builds locally | The install steps fetch `compose.yaml` from `master` by URL, and a second `docker-compose.yml` beside it would make Compose warn. It now pulls `ghcr.io/f3nici/dockge:latest`. |
| D6 | CI jobs keep the names the `master` ruleset requires | "Lint & Type Check", "Unit Tests" and "Build Frontend" run the steps of `checks.yml` as separate jobs, because a called workflow's jobs report as "Checks / ...". `release.yml` calls `checks.yml`. |
| D7 | `release.yml` replaces `docker-image.yml`; the beta image is pushed only after CI is green | Beta used to build on every push to `master` whatever CI said. `auto-release.yml` now starts `release.yml`. |
| D8 | Images go to `ghcr.io/f3nici/dockge`, mirrored to `docker.io/f3nici/dockge` when `DOCKER_USERNAME` and `DOCKER_PASSWORD` are set | Secret names kept from before. amd64, arm64 and arm/v7; `--target release`. |
| D9 | Trivy scans the amd64 image on every CI run and before a release; only a fixable critical fails it | |
