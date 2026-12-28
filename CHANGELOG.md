# Changelog

Release notes for each version, ready to paste into a GitHub release. The newest is first.

## Unreleased

- Saving or deploying a stack from a page that is out of date (the stack was saved from another browser, or its files were edited on disk, since the page loaded) is refused with "This changed on another device, reload to see it", instead of silently undoing the other change. The compose file, .env and override are all covered.
- After changing your password, this browser stays signed in through a dropped connection. Other browsers are still signed out, as before.
- With the connection down, a save, deploy or other request now fails at once with "No connection to Dockge. Check your network, then try again." It used to be held and sent on reconnect, where it failed as "not logged in" or ran after you had already pressed it again. The sign-in and setup buttons come back after a dropped connection instead of staying greyed out.
- Deploy, Save, Sign in, Create (setup) and Update Password ignore a second press while the first is still running.
- Setup trims the username and refuses an empty one, or a password of only spaces, in plain words. Spaces inside a password are kept. Sign in finds the account when the username is typed with a stray space.
- Length limits on the server: username 255, new password 1024, agent name 255, agent URL 2048, tags 64 each and 50 per stack. Repeated tags are dropped.
- Times on the update history, trash, API keys, passkeys and dashboard are shown in Dockge's configured time zone rather than the browser's. The auto update schedule now runs in that zone too: before, it used the server process's zone, which differed from what Settings showed when the zone was set there and not by `TZ`.
- Names, tags and usernames wrap instead of widening the page, and right-to-left text in them shows in the right order.
- Right-click paste in a terminal says how to paste when the browser blocks clipboard access, instead of doing nothing.
- The sign-in page no longer shows a vertical scrollbar on a normal-sized window. It sized itself to the whole window and sat under the header, so it always ran past the bottom (#111).
- README: screenshots of the current look, light and dark, desktop and phone, and the Fenici look, passkeys and the authenticator code under Features. The Screenshots workflow sets up a few made-up stacks first, so the pictures have something on them.

## V2.5.1

`docker pull ghcr.io/f3nici/dockge:V2.5.1`

### Upgrading

- Change the image to `ghcr.io/f3nici/dockge:V2.5.1` (or `f3nici/dockge:V2.5.1`), or pull `latest`, on the master and on every agent. Nothing else to do.
- Your next sign-in with a password moves it to the new hash. Other devices signed in with "remember me" are asked to sign in once more after that.

### Security

- Passwords are hashed with argon2id (19 MiB memory, 2 passes, 1 lane, as OWASP suggests) in place of bcrypt. A bcrypt password still signs in and is rehashed at that sign-in, so nobody resets anything. New recovery codes for the authenticator are hashed the same way; ones already issued keep working.

**Full Changelog**: https://github.com/f3nici/dockge/compare/V2.5.0...V2.5.1

## V2.5.0

`docker pull ghcr.io/f3nici/dockge:V2.5.0`

### Upgrading

- Change the image to `ghcr.io/f3nici/dockge:V2.5.0` (or `f3nici/dockge:V2.5.0` on Docker Hub), or pull `latest`, on the master and on every agent. The database update runs by itself on first start.
- If you turn on the authenticator code, an agent that signs in with only a password is refused. Upgrade agents first, or leave the code off.

### New

- **Fenici look.** The same quiet Material style as the other Fenici apps, with Dockge's blue accent and the Geist font.
- **Auto/Light/Dark** under *Settings → Appearance*. Auto follows the device and is the default.
- **Passkeys and an authenticator code** under *Settings → Security*. Sign in with a passkey first, or the password as before. The authenticator code is off by default and comes with ten one-use recovery codes.

### Changed

- Images are published to GitHub's registry, `ghcr.io/f3nici/dockge`, and mirrored to Docker Hub as `f3nici/dockge`, so either name keeps working. `compose.yaml` now pulls from `ghcr.io`.
- The beta image is pushed only after every check on `master` passes, and each build is started, health checked and scanned for vulnerabilities first.
- Base images are pinned by digest, and Dependabot proposes updates to them, to the workflow actions and to npm packages each week.

### Fixed

- `npm run reset-password` works inside the container again; the image was missing the script.

### Security

- `semver` updated to 7.8.6 (and 6.3.2 where an older tool needs it) for a slow-regex flaw in version range parsing, and `tar` to 8.1.9.

**Full Changelog**: https://github.com/f3nici/dockge/compare/V2.4.0...V2.5.0

## V2.4.0

`docker pull f3nici/dockge:V2.4.0`

### Upgrading

- Change the image to `f3nici/dockge:V2.4.0`, or pull `f3nici/dockge:latest`, on the master and on every agent. Nothing in `compose.yaml` has to change.
- The trash and the image version need 2.4.0 on the host that runs the stack. Agents still on 2.3.0 keep working: their stacks are deleted straight away as before, and their containers show no version line.

### New

- **Trash for deleted stacks** (#98). Deleting a stack stops it as before, then moves its folder, data and all, into `.trash` inside the stacks folder instead of removing it. *Settings → Trash* lists what is there on each host, with Restore, Delete forever and Empty trash. Items are removed for good after 30 days; change that under *Settings → General*, where 0 turns the trash off. Turning it off never removes what is already in the trash. Each agent has its own trash and its own setting.
- **Image version on each container** (#99). A running container shows the version its image says it is, from the OCI `org.opencontainers.image.version` label or linuxserver.io's `build_version`, so a service on `latest` still shows which release it runs. *Find matching tags* asks the registry which version tags point at the very same image, such as `1.27.3` and `1.27` for an `nginx:latest`.

**Full Changelog**: https://github.com/f3nici/dockge/compare/V2.3.0...V2.4.0

## V2.3.0

`docker pull f3nici/dockge:V2.3.0`

### Upgrading

- Change the image to `f3nici/dockge:V2.3.0`, or pull `f3nici/dockge:latest`, on the master and on every agent. Nothing else in `compose.yaml` has to change.
- Optional environment variables:
  - `DOCKGE_MCP_ENABLED=true` turns the MCP server on and keeps it on. Without it, the toggle in *Settings → API* decides, and it starts off.
  - `DOCKGE_MCP_ALLOWED_ORIGINS` lists browser-based MCP clients allowed to call it, comma separated, for example `http://localhost:6274` for the MCP Inspector. Claude Code and other programs need nothing here.
- Agents need 2.3.0 for the new logs endpoint and the `get_stack_logs` tool. Everything else works with agents on 2.2.0.

### New

- **MCP server** at `/mcp`. Claude and other MCP clients can list stacks, read their status, logs and compose files, and start, stop, restart and update them, on this host and its agents. It is off until turned on, needs an API key, and gives read-only keys only the tools that change nothing. No tool deletes, takes a stack down or prunes. To connect Claude Code: `claude mcp add --transport http dockge https://<your dockge>/mcp --header "Authorization: Bearer <key>"`. See the README for the tools.
- **Logs over the REST API**: `GET /api/stacks/:name/logs`, with `service`, `tail`, `since` and `timestamps`.
- **Default override file** for new stacks, under *Settings → General* (#100). New stacks start with it in the override editor.

### Fixed

- `${VAR:-default}` substitution applies when a stack has no `.env`, and inside lists of maps such as long-syntax ports and volumes.
- Numeric and long-syntax ports no longer break the container card.
- Agents behind a base path connect, and testing an agent times out instead of hanging.
- One-shot services that exited with code 0 no longer mark a stack as exited or send a "service down" notification. Restarting and dead containers count as exited.
- Stacks Dockge does not manage no longer fail to load their status.
- ntfy notifications time out after 10 seconds instead of hanging.
- The ntfy test notification no longer sends the saved token or password to a different server than the one saved.
- Stack names such as `..` or names with slashes are refused before any path is built.
- Two setups at once could both create a user, and two updates of Dockge's own stack at once could both run. Both are refused now.

### Security

- Updated socket.io, express, ws, tar and the build tools to clear their published advisories. `npm audit` reports no high or critical issues.
- Healthcheck binary built with Go 1.25.

**Full Changelog**: https://github.com/f3nici/dockge/compare/V2.2.0...V2.3.0
