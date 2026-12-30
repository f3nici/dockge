<div align="center" width="100%">
    <img src="./frontend/public/icon.svg" width="128" alt="" />
</div>

# Dockge (f3nici edition)

A web UI for managing Docker Compose stacks on a host and its agents, forked from [hamphh/dockge](https://github.com/hamphh/dockge), which is a fork of the excellent [louislam/dockge](https://github.com/louislam/dockge).

For general information about using Dockge, please refer to the [original project documentation](https://github.com/louislam/dockge).

## Features

This fork includes all features from [hamphh/dockge](https://github.com/hamphh/dockge) plus additional enhancements.

### From hamphh/dockge

- **Enhanced Dashboard** - Agent renaming, agent maintenance, and stack list filtering
- **Agent Maintenance** - List and prune containers, images, networks, and volumes
- **Update Management** - Enhanced update notifications with changelogs and skip options
- **Service Controls** - Disable update checks, add changelog links, ignore service status
- **Health Monitoring** - Unhealthy status display (updated within 5 minutes)
- **UI Improvements** - Fullscreen YAML editor, collapsible terminal, button tooltips
- **Mobile Optimized** - Responsive layout with separate views for home and stack list
- **Container Controls** - Direct container management from the interface
- **Image Updates** - Notifications via skopeo integration with option to prune after updates

### From f3nici/dockge (this fork)

- **Fenici Look** - The same quiet Material style as the other Fenici apps, with Dockge's blue accent and the Geist font. Auto, Light or Dark under *Settings → Appearance*; Auto follows the device.
- **Passkeys and an Authenticator Code** - Under *Settings → Security*. Sign in with a passkey first, or the password as before. The authenticator code is off by default and comes with ten one-use recovery codes. Passwords are hashed with argon2id.
- **Terminal Copy/Paste** - Copy and paste support in the terminal interface
- **[NTFY](https://ntfy.sh) Notification Support** - Monitor service and stack status changes
- **Tagging with folders** - Add tags to stacks to place them into folders
- **Bug Fixes** - Fixes for any issues i've encountered as i've used dockge
- **UI/UX Improvements** - Adjusted about page & updated title
- **Dockge Update Checker** - Now checks for updates to dockge
- **Clear Console Button** - Button to clear the console
- **Generate Password Button** - Next to .env, creates a 32 random string to use for SECRET varibles or passwords.
- **Agent Console** - Open a console directly on any online agent from the dashboard
- **Full-Width Log Option** - Appearance setting to show the stack log full width for easier scanning
- **Scheduled Auto Update** - Pull new images and recreate stacks on a configurable cron schedule, with an "Update now" button. Each stack picks *Always update*, *Never update*, or *Inherit from settings* on its own page, saved as `x-dockge.auto-update` in its compose file. Stacks that don't pick follow the global default in Settings, which is "Do nothing" out of the box. One schedule covers every stack you can see: each run also asks every agent to update its own stacks with the same settings.
- **Registry Logins** - Sign in to Docker Hub (or any other registry) under *Settings → Registries*, so update checks and pulls no longer run anonymously. Docker Hub allows about 100 anonymous pulls per 6 hours per IP address and every image update check spends one, which a busy host burns through quickly; signing in roughly doubles the allowance and counts it against your account instead. The page also shows how many pulls are left in the current window. Credentials are written to a docker `config.json` in the data directory, which is passed to skopeo (`--authfile`) and to the docker CLI (`DOCKER_CONFIG`). Each endpoint has its own logins, so add them on your agents too.
- **Compose Override Editing** - Edit `compose.override.yaml` from the stack page, alongside the main compose file. Whichever of the names Docker Compose accepts a stack already uses is kept, and clearing the editor deletes the file rather than leaving an empty one behind. Agents that predate this simply do not offer the editor.
- **Stack Notes** - A free-text notes box on each stack, stored as `x-dockge.notes` in the compose file so the notes travel with the stack through a backup or a move to another host.
- **Log Filtering** - A filter box on the stack and service logs that narrows the output to matching lines. Lines that scrolled past before you started typing are still searched, and clearing the box puts the whole log back.
- **Unset Variable Warnings** - `${VARIABLES}` the `.env` does not define are underlined in the compose editor. Docker Compose silently replaces them with an empty string, so a typo in a name would otherwise blank an image tag or a port without a word. Variables with a default are left alone.
- **Default Compose Template** - Set a starting compose file under *Settings → General*, used in place of the built-in example whenever you add a stack.
- **Configurable Base Path** - Serve Dockge under a subpath of a domain, such as `https://example.com/dockge/`, with `DOCKGE_BASE_PATH=/dockge` (or `--base-path`). Static assets, the socket connection and the routes in the address bar all move under the prefix, and the bare domain redirects to it.
- **Shared Compose Blocks** - Services that take their configuration from a shared block with `<<: *common` now report the image they inherit instead of none.
- **Included Services** - A stack whose compose file pulls its services in with `include:` shows the containers Docker is running for it, instead of appearing empty.
- **Compose File Fidelity** - Values written with a leading zero, such as `mode: 0755`, keep that form when Dockge writes a compose file back. Docker Compose reads them as octal, so rewriting them as `755` changed what they meant.
- **A Proper Console** - The console hands every key straight to bash, so it behaves like an ordinary terminal: Tab completion, Ctrl+R, bash's own history on Up and Down, and full-screen programs. `nano` is installed for editing files, `clear` works, and the prompt and `ls`/`grep` output are in colour. Each browser tab has a shell of its own, which keeps running for ten minutes after you leave the page, so you come back to it, and to whatever was open in it, as you left it. Copy and paste work as before, on desktop and mobile; inside a full-screen program such as nano, Ctrl+V goes to the program and Ctrl+Shift+V pastes.
- **Git in the Image** - `git` is installed for cloning repositories, such as a project that builds its own image and so has to be deployed from its source. In the console, which opens in the stacks folder, `git clone` a repository whose compose file is at the top, then *Scan Stacks Folder*, and Deploy. An SSH client is included for `git@` URLs; mount the keys into `/root/.ssh`, since the container's home directory is not kept across an update.
- **Host Resource Usage** - Each agent on the dashboard shows the CPU, memory and disk usage of the machine it runs on, next to its status, in the same style as a container's usage on the stack page. CPU is averaged over all cores across the last 5 seconds, and disk is the filesystem holding the stacks directory; hover over a figure for the details. Agents older than 2.2.0 simply show none.
- **Update History** - Every update of a stack or a service is written down: when it ran, what started it (*Manual*, *Auto update* or *API*), whether it worked, how long it took, and what it printed, kept as the lines a pull finally left on screen rather than every redraw of its progress bars. Open it from the menu under your profile. Each instance keeps the history of its own stacks, the last 500 updates, and the page puts the master and all its agents together, newest first; agents older than 2.2.0 have none to show. Idea from [finder39/dockge](https://github.com/finder39/dockge), whose table layout it shares, so a database carried over from there keeps its history.
- **REST API** - For Home Assistant, Homepage, scripts and anything else that is not a browser. See [REST API](#rest-api) below.
- **Updating Dockge's Own Stack** - When Dockge runs in a stack in its own stacks folder, updating, deploying, starting or restarting that stack no longer leaves it stopped halfway. `docker compose up` run from inside Dockge used to stop Dockge, and with it the very command that was meant to start the new container. Dockge now pulls the images itself, then hands the last step to a short-lived helper container, which runs Dockge's own image with Dockge's volumes, so compose sees exactly the paths it sees from Dockge, and outlives the restart. Once Dockge is back, the helper's output is added to the update history. Stopping or taking down that stack, or deleting it, is refused with what to run on the host instead, since nothing would be left to start it again. An auto update run updates Dockge's own stack last, after every other stack and every agent.
- **Scheduled Work on the Dashboard** - Each agent on the dashboard shows when it next checks for image updates, and when its stacks are next auto updated: for an agent, that is the master's next run, which covers every agent, or the agent's own schedule if it has one that comes first. Agents older than 2.2.0 show neither.
- **Default Override File** - Settings → General can hold a default `compose.override.yaml` as well as a default `compose.yaml`. New stacks start with it in the override editor, so labels such as Caddy's can live there while the compose file stays as you copied it.
- **MCP Server** - Claude and other MCP clients can list stacks, read their status, logs and compose files, and start, stop, restart and update them, on this instance and its agents. Off by default; see [MCP server](#mcp-server).
- **Trash for Deleted Stacks** - Deleting a stack moves its folder into `.trash` in the stacks folder instead of removing it. *Settings → Trash* restores or removes them, and they go for good after 30 days, or however many days *Settings → General* says. 0 turns the trash off. Each agent keeps its own.
- **Image Version** - Each running container shows the version its image's labels give, so a service on `latest` still says which release it runs. *Find matching tags* asks the registry which version tags point at the same image.

## Screenshots

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/dashboard.png" alt="The home screen: stacks down the side, how many are active, the Docker Run box and the agents"></td>
    <td width="50%"><img src="docs/screenshots/stack-dark.png" alt="A stack in dark mode: its containers, auto update, compose.yaml and the log"></td>
  </tr>
  <tr>
    <td align="center"><sub>Home</sub></td>
    <td align="center"><sub>A stack, in dark</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/sign-in.png" alt="The sign-in page: a passkey first, or a username and password"></td>
    <td width="50%"><img src="docs/screenshots/security.png" alt="Settings, Security: the password, passkeys and the authenticator code"></td>
  </tr>
  <tr>
    <td align="center"><sub>Sign in with a passkey, or a password</sub></td>
    <td align="center"><sub>Passkeys and an authenticator code</sub></td>
  </tr>
</table>

<table>
  <tr>
    <td width="33%"><img src="docs/screenshots/phone-dashboard.png" alt="The home screen on a phone"></td>
    <td width="33%"><img src="docs/screenshots/phone-stack-dark.png" alt="A stack on a phone in dark mode"></td>
    <td width="33%"><img src="docs/screenshots/phone-appearance.png" alt="Settings, Appearance on a phone: Auto, Light or Dark"></td>
  </tr>
  <tr>
    <td align="center"><sub>On a phone</sub></td>
    <td align="center"><sub>A stack, in dark</sub></td>
    <td align="center"><sub>Auto, Light or Dark</sub></td>
  </tr>
</table>

<sub>Everything in these screenshots is made up. CI takes a fresh set, light and dark, desktop and phone, on every pull request.</sub>

## Quick start (Docker Compose)

1. Navigate to a directory where you want to store your Dockge setup (recommened to use a fast drive):
```bash
cd /path/to/your/docker/setup
```

2. Download the compose file:
```bash
curl -o compose.yaml https://raw.githubusercontent.com/f3nici/dockge/master/compose.yaml
```

3. Start Dockge:
```bash
docker compose up -d
```

4. Access Dockge at `http://localhost:5001`

⚠️ **Important:** Make a backup of your Dockge data folder before migrating from the original or hamphh's version, as this image modifies the database.

The image is `ghcr.io/f3nici/dockge`. The Docker Hub name `f3nici/dockge` is a mirror of the same image and still works.

### Supported platforms

Currently, the image is built for:
- **linux/amd64**
- **linux/arm/v7**
- **linux/arm64**

### Multi-server setup

If you're using Dockge with multiple agents, update the image to `ghcr.io/f3nici/dockge:latest` (or `f3nici/dockge:latest`) on **all endpoints**.

## Configuration

Settings are environment variables on the Dockge service in `compose.yaml`. [.env.example](.env.example) lists every one with what it does. The usual ones:

| Variable | What it does |
|----------|--------------|
| `DOCKGE_STACKS_DIR` | Where stacks live inside the container. Mount the host folder at the same path. |
| `DOCKGE_ENABLE_CONSOLE` | `true` turns on the console in the web UI. |
| `DOCKGE_BASE_PATH` | Serve Dockge under a subpath, such as `/dockge`. |
| `DOCKGE_API_KEY` | A REST API key without creating one in *Settings → API*. |
| `DOCKGE_API_KEY_ACCESS` | What that key may do: `read`, `operate` or `full` (the default). |
| `DOCKGE_MCP_ENABLED` | `true` keeps the MCP server on. |

### REST API

The REST API lets other tools list and manage stacks on this instance and on all of its agents. It is off until a key exists: create one under *Settings → API*, or set `DOCKGE_API_KEY` in Dockge's environment. Only a hash of each key is stored, so a key is shown once, when it is created. Each key has an access level, which can be changed later without replacing the key:

- **Read-only**: GET requests only.
- **Operate**: also start, stop, restart and update stacks, and run auto update now.
- **Full access**: everything, including `/api/system/prune` and changing the schedule.

Send the key in an `X-API-Key` header, or as `Authorization: Bearer <key>`:

```bash
curl -H "X-API-Key: dk_..." http://localhost:5001/api/stacks
```

The endpoints and what they return follow the REST API of [finder39/dockge](https://github.com/finder39/dockge), so its [Home Assistant integration](https://github.com/finder39/ha-dockge) and [Dockge Card](https://github.com/finder39/dockge-card) work with this fork too. Every endpoint about a single instance takes `?endpoint=`, which is an agent's endpoint (`192.168.1.20:5001`) or its name (`Voltorb`); without it, the request is about this instance, or about every instance for the lists. Agents have to run 2.2.0 or newer to be managed through the API.

| Method | Path | What it does |
|--------|------|--------------|
| GET | `/api/health` | Whether Dockge is up, and its version. Needs no key. |
| GET | `/api/agents` | This instance and its agents, with their versions. `/api/agents/status` adds whether each is connected. |
| GET | `/api/stacks` | Every stack on every instance, with its services, status, and whether it has image updates waiting and takes part in auto update |
| GET | `/api/stacks/:name/status` | One stack, freshly read |
| GET | `/api/stacks/:name/logs` | Recent log lines of the stack's containers, as `{ "logs": "...", "truncated": false }`. Query: `service`, `tail` (lines per container, up to 2000), `since` (`30m`, or a timestamp), `timestamps=true`. Agents need 2.3.0 or newer. |
| POST | `/api/stacks/:name/start` | Start a stack. Also `stop` and `restart`. |
| POST | `/api/stacks/:name/update` | Pull a stack's images and recreate it. Body: `{ "prune": true, "pruneAll": false }`, both optional and off by default. |
| POST | `/api/stacks/:name/check-updates` | Ask the registries whether a stack's images have updates |
| GET/PUT | `/api/stacks/:name/auto-update` | Read or set the stack's auto update setting. Body: `{ "enabled": true }`, `false`, `null` to follow the default, or `{ "policy": "always" \| "never" \| "inherit" }`. |
| POST | `/api/update-all` | Update every running stack that is behind, whether it takes part in auto update or not. Answers straight away with 202. |
| POST | `/api/system/prune` | `docker system prune`. Body: `{ "all": true, "volumes": false }`, the defaults. |
| GET | `/api/update-history` | The update history of every instance, newest first. Query: `limit`, `offset`, `stack`, `search`, `trigger` (`manual`, `scheduled`, `api`), `success`. |
| GET | `/api/update-history/:id` | One entry, with its output. Pass `?endpoint=` for an agent's. |
| GET/PUT | `/api/scheduler` | The auto update schedule: `enabled`, `cronExpression`, `defaultBehaviour` (`none` or `update`) and `pruneAfterUpdate`, plus the next run, the next image check, and whether a run is going on now |
| POST | `/api/scheduler/trigger` | Run auto update now, like *Update now* in Settings. Answers straight away with 202. |

Errors come back as `{ "ok": false, "error": "..." }` with a matching status: 401 for a missing or wrong key, 403 for something the key's access level does not cover, 404 for a stack or agent that is not there, 409 for something already running or refused (such as stopping Dockge's own stack), and 502 or 504 when an agent cannot be reached or does not answer in time.

### MCP server

Dockge can act as an [MCP](https://modelcontextprotocol.io) server, so Claude and other MCP clients can look after your stacks. It is off by default. Turn it on under *Settings → API*, or set `DOCKGE_MCP_ENABLED=true` in Dockge's environment. It also needs an API key, the same keys the REST API takes; a read-only key only gets the tools that change nothing, and the other levels get all of them.

To connect Claude Code:

```bash
claude mcp add --transport http dockge https://dockge.example.com/mcp --header "Authorization: Bearer dk_..."
```

Any other client: add a Streamable HTTP server at `https://<your dockge>/mcp`, with the header `Authorization: Bearer <key>` (or `X-API-Key: <key>`). Put Dockge behind HTTPS before reaching it from outside your network, since the key travels with every request.

| Tool | What it does | Read-only key |
|------|--------------|---------------|
| `list_agents` | This host and its agents, whether each is connected, and their versions | Yes |
| `list_stacks` | Every stack on every host, with its state, services and waiting image updates | Yes |
| `get_stack` | One stack, freshly read, with each container's state, health, image and ports | Yes |
| `get_stack_logs` | Recent log lines, for the whole stack or one service; `tail`, `since`, `timestamps` | Yes |
| `get_stack_compose` | The stack's compose.yaml. Its `.env` is never sent, since that is where secrets go. | Yes |
| `check_stack_updates` | Ask the registries whether the stack's images have newer versions | Yes |
| `get_update_history` | Past updates, newest first | Yes |
| `get_scheduler` | The auto update schedule and whether a run is going | Yes |
| `start_stack`, `stop_stack`, `restart_stack` | Start, stop or restart a stack | No |
| `update_stack` | Pull a stack's images and recreate what changed, recorded in the update history | No |

Every tool that is about one stack takes `agent`, an agent's endpoint or name, to act on that agent instead of this host. Nothing deletes: there are no tools to remove or take down a stack, or to prune. Starting, stopping and updating only work on stacks Dockge manages. When an action is still going after about a minute, the tool says so and the work carries on; `get_stack` or `get_update_history` shows how it ended.

Browser-based clients send an `Origin` header, and requests from a page on another site are refused. To use one, such as the MCP Inspector, list its origin in `DOCKGE_MCP_ALLOWED_ORIGINS` (comma separated, for example `http://localhost:6274`).

## Backups and recovery

Everything Dockge keeps is in two folders on the host:

- `./data` (mounted at `/app/data`): the SQLite database `dockge.db` with users, settings, agents, API keys and the update history, and the registry logins in `docker/config.json`.
- `./stacks` (mounted at `/opt/stacks`): each stack's `compose.yaml`, `.env` and any data it keeps beside them, plus `.trash` for deleted stacks.

Back up both folders. Stop Dockge first (`docker compose stop`) for a consistent copy of the database; the stacks themselves keep running.

To restore, put the folders back and start Dockge again.

A lost password is reset on the server:

```bash
docker compose exec dockge npm run reset-password
```

## Development

```bash
npm ci
npm run dev          # backend on 5001 and the Vite dev server
npm run lint
npm run check-ts
npm test
npm run build:frontend
```

`docker compose -f docker-compose.build.yml up -d --build` builds and runs the image from a checkout. `extra/smoke.sh <image>` checks a built image starts and answers.

How this fork is built, and where it differs from the Fenici standard, is in [STANDARDS.md](STANDARDS.md), [CLAUDE.md](CLAUDE.md) and [docs/10-decisions.md](docs/10-decisions.md).

### Release notes

For detailed information about changes and updates, see the [releases page](https://github.com/f3nici/dockge/releases). [CHANGELOG.md](CHANGELOG.md) has the notes for each release.

### Publishing a release

Releases publish themselves. Bump the version in `package.json`, add its `## VX.Y.Z` section to `CHANGELOG.md`, and merge to `master`. Once CI is green, the *Auto release* workflow tags that commit `VX.Y.Z`, publishes the release (the pull line, that version's changelog section and the merged pull requests) and starts the image build. A merge that leaves the version as it is only builds `beta` (and `beta-<short sha>`), once CI is green.

Publishing a release by hand still works: *Releases → Draft a new release*, tag `VX.Y.Z` on `master`, *Publish release*. *Auto release* then sees the tag and does nothing.

A release build the image for amd64, arm64 and armv7 and pushes it as the release tag and as `latest`. A release marked as a pre-release only gets its own tag. The *Release* run under *Actions* shows when it is done. Images go to `ghcr.io/f3nici/dockge` and are mirrored to Docker Hub as `f3nici/dockge`.

## Licence

MIT, as upstream Dockge. See [LICENSE](LICENSE).
