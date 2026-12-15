# Dockge (f3nici edition): instructions for Claude Code

A fork of [louislam/dockge](https://github.com/louislam/dockge), by way of
hamphh/dockge: a web UI for Docker Compose stacks on one host and its agents.
Runs as one container with the host's Docker socket mounted. The build
standard is [STANDARDS.md](STANDARDS.md); this repo's exceptions to it are in
[docs/10-decisions.md](docs/10-decisions.md).

## Stack

Vue 3 + TypeScript + Bootstrap 5 (SCSS) built by Vite; Node 22 backend in
TypeScript run by tsx; socket.io for the UI, Express for the REST API and the
MCP server; SQLite through knex and redbean-node; Vitest; ESLint
(`.eslintrc.cjs`, upstream's).

## Hard rules

- Keep upstream's structure and file names so upstream merges stay easy. Put
  Fenici changes in their own files where you can.
- Licence stays MIT (upstream's). No PolyForm.
- Never break existing users: logins, API keys, the REST API, the MCP server,
  agents on older versions, `compose.yaml` installs.
- Database changes are knex migrations in `backend/migrations`, additive, with
  a working `down`.
- The image keeps amd64, arm64 and arm/v7, the `release` build target, and
  `V`-prefixed tags (`V2.4.0`). `ghcr.io/f3nici/dockge` first, Docker Hub
  `f3nici/dockge` as a mirror.
- The CI job names "Lint & Type Check", "Unit Tests" and "Build Frontend" are
  required checks on `master`; keep them. `ci.yml` must stay named `CI`, since
  `auto-release.yml` starts on it.
- Australian English in new user-facing strings (`frontend/src/lang/en.json`),
  no em dashes, short factual comments and commits.

## Test

```bash
npm ci
npm run lint
npm run check-ts
npm test
npm run build:frontend
extra/smoke.sh <image>   # after building the image
```

## Release

Bump `version` in `package.json`, add its `## VX.Y.Z` section to
`CHANGELOG.md`, merge. `auto-release.yml` tags it and starts `release.yml`.
