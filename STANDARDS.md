# Fenici build standard

One way to build, ship and look, across everything Sebastian makes. Agreed 15 Dec 2026.
Where a repo's own docs/10-decisions file disagrees, this file wins for the areas it covers;
record the change there as a new decision that points here.

Applies to: Pitlane, CareLane, Fiscus, Munda, Loquor, Dockge (fork), Familywebs, Fenici Family
Care site, Fenici blog. Vigilo is the reference for conventions but is not being converted.

## 1. Stacks (two, on purpose)

| Kind | Stack | Repos |
| --- | --- | --- |
| Node app | Vue 3 + Vite, Express, Drizzle + SQLite (better-sqlite3), Tailwind with CSS-variable tokens, Vitest, ESLint flat config + Prettier | Pitlane, CareLane |
| Python app | FastAPI, Jinja2 + HTMX, SQLAlchemy 2 + Alembic, SQLite, plain CSS tokens, pytest, ruff + mypy + djlint, hashed lockfile | Fiscus, Munda, Loquor |
| Exceptions | Familywebs stays React + Vite; Dockge keeps upstream's structure (Vue + Bootstrap) so upstream merges stay easy; the two sites stay static HTML (FFC) and Astro (blog) | |

No stack changes without a new decision. New apps pick one of the two.

## 2. Look: "Fiscus Material"

Material, kept quiet. Fiscus's `static/css/app.css` is the source of truth for tokens and
components; CareLane's `src/assets/main.css` + `tailwind.config.js` is the Tailwind mapping.

- **Font:** Geist variable, self-hosted (woff2 in the repo, no Google Fonts call).
  Monospace: `ui-monospace, SFMono-Regular, Menlo, monospace`.
- **Surfaces:** tonal blue-grey ground, white cards with one large radius, no edge and no
  shadow at rest. Radii: card 20px, inner panel 12px, control 10px, chip 8px.
- **Buttons:** pill shaped. Primary (filled accent) for the one main action of a screen,
  tonal for secondary, text buttons otherwise.
- **Nav:** an indicator pill marks the current screen. Bottom nav on phones, rail or side nav
  on desktop. Snackbar for confirmations.
- **Colour:** neutrals are shared. Colour only where something is due, over, short or
  failed, plus each app's accent. Every text/background pair meets WCAG AA (4.5:1, or 3:1
  for large text and field outlines) in both themes.
- **Per-app accent** (the only colour that differs, so apps can be told apart):

| App | Accent (light) | Note |
| --- | --- | --- |
| Fiscus | `#1d5fd6` cobalt | as now |
| CareLane | `#6750a4` violet | was cobalt, same as Fiscus |
| Munda | `#2e7656` green | as now |
| Loquor | `#8e3a87` plum | was cobalt, same as Fiscus |
| Pitlane | `#c2410c` orange | darker shade of the brand orange `#ff6b35` so white text passes AA; brand orange stays for logo |
| Dockge | `#1f6fb2` blue | from upstream `#74c2ff`, darkened for AA in light; `#74c2ff` in dark |
| Familywebs | `#0f6e6e` teal | as the Dec redesign |
| FFC site | `#0e3a43` estuary | site keeps its own brand palette for imagery and headings |
| Blog | `#0e7490` cyan | `#00e5ff` in dark |

Dark-theme accents are lighter tints of the same hue, chosen for AA on the dark surface.

Sites (FFC, blog) take the tokens, font, radii and theme setting, but keep their own page
layouts; they are public pages, not app screens.

## 3. Light and dark

- Three-way setting: **Auto / Light / Dark**. Auto (the default) follows the device.
- Apps with accounts store it per user (server side) and also in localStorage so the login
  page and first paint match. Apps without accounts (Familywebs, sites) use localStorage.
- Applied as `data-theme="light|dark"` on `<html>` by a tiny inline-free script loaded in
  `<head>` before CSS paints (no flash). Auto removes the attribute and CSS falls back to
  `prefers-color-scheme`.
- The control lives in Settings (apps) or the footer/header (sites, Familywebs), as a
  segmented button with the three options.

## 4. Sign in: CareLane's

One login page, the same everywhere an app has accounts (Pitlane, CareLane, Fiscus, Munda,
Loquor, Dockge):

1. App name and icon, one card, centred.
2. **Sign in with a passkey** (primary button, first).
3. Divider "or use your password", then Username, Password, Sign in (tonal).
4. If the account has an authenticator app turned on, a second step asks for the 6-digit
   code (TOTP, RFC 6238, 30s, one step either side), with "Use a recovery code" beside it.
5. Rate limited, generic error ("That username or password is wrong"), no user enumeration.
6. Lost access is fixed from the server: a CLI command (`reset-password` / `recovery-link`),
   never an email or HTTP reset.

Account settings let a user add/remove passkeys, change password, and turn the
authenticator code on or off (with recovery codes shown once). Passwords hashed with argon2id
at 19 MiB memory, 2 passes, 1 lane (OWASP); an older bcrypt or scrypt hash still verifies and
is rehashed to argon2id at that sign-in. Session cookie:
HttpOnly, Secure when served over HTTPS, SameSite=Lax, rotated on sign-in.

Fiscus and Munda get a password back (they were passkey only, D52). A user may still choose
to have no password.

## 5. CI and releases

Same files in every repo, actions pinned to full commit SHAs, Dependabot on for actions,
Docker and the package manager.

| File | Does |
| --- | --- |
| `checks.yml` | Reusable: format, lint, typecheck, test, build. Called by CI and Release. |
| `ci.yml` | On push and PR: checks, build the image, smoke test it, then on a green `main` push `:beta` and `:beta-<short sha>`. Other branches push nothing (PRs never push). |
| `auto-release.yml` | After a green main build, if the version has no tag yet: tag, publish the GitHub release from the CHANGELOG section, then start `release.yml` on the tag. |
| `release.yml` | Re-runs checks, builds, pushes `:<version>` and moves `:latest`. |
| `dependabot.yml` | Weekly, grouped. |

- **Registries:** GitHub's registry `ghcr.io/f3nici/<app>` is the main one (needs no
  secrets). Docker Hub is a mirror, pushed only when `DOCKERHUB_USERNAME` and
  `DOCKERHUB_TOKEN` secrets exist, so existing Docker Hub image names keep updating.
- **Platforms:** linux/amd64 and linux/arm64 (Dockge keeps arm/v7 too).
- **Scan:** Trivy on the built image; fail only on a fixable critical.
- **Version:** one source per repo (package.json / VERSION / version.js / CHANGELOG heading),
  existing tag styles kept (Dockge `V2.4.0`, sites `v1.0.0`, others `1.9.2`).
- A release is a merged version bump with a CHANGELOG entry. Nothing to do by hand.
- **When to release:** every 5 features merged since the last release. Until then `main`
  ships as `:beta` only and the CHANGELOG's Unreleased section collects them. A security fix
  is released straight away, with whatever else is unreleased. Fixes that are not security
  wait for the next release.

## 6. Containers

- Multi-stage build, no compiler in the runtime image, base pinned by digest.
- Runs as a non-root user (dropping privileges with gosu in the entrypoint is fine where a
  bind mount needs a chown). All state under one volume (`/data`, or the existing paths).
- `HEALTHCHECK` in the Dockerfile. One container per app; SQLite, no separate DB container.
- `docker-compose.yml` for users pulls `ghcr.io/f3nici/<app>:latest`;
  `docker-compose.build.yml` builds locally. `.env.example` lists every variable.

## 7. Repo layout and docs

Every repo has: `README.md`, `CHANGELOG.md` (Keep a Changelog), `LICENSE`, `SECURITY.md`,
`CLAUDE.md`, `STANDARDS.md` (this file), `.env.example` where there is config, and `docs/`
numbered like Fiscus (`01-product`, `02-architecture`, `03-data-model`, `04-routes`,
`06-security`, `10-decisions`, `guide.md`, `screenshots/`). Small repos may skip docs that
would be empty.

README sections in this order: one-line summary, Features, Screenshots, Quick start (Docker
Compose), Configuration, Backups and recovery, Development, Licence.

**The README and its screenshots stay current.** A pull request that changes how a screen
looks, adds or removes a feature, or changes how people sign in also updates the README's
Features and the images in `docs/screenshots/`, in the same pull request. The Screenshots
workflow takes the sign-in page and the main screens, light and dark, desktop and phone, on
every pull request, with made-up data; copy the ones the README shows from that run (or the
repo's own screenshot script). The README shows at least the sign-in page, the main screen in
light and dark, and a phone. Everything in a screenshot is made up.

## 8. Licence

PolyForm Noncommercial 1.0.0, `Copyright (c) 2026 Fenici`, with the short preamble Fiscus
uses and a `COMMERCIAL-LICENCE.md`. Dockge stays MIT (upstream's licence) with Fenici's
changes also MIT. Image label `org.opencontainers.image.licenses=PolyForm-Noncommercial-1.0.0`.

## 9. Writing

Australian English in every user-facing string. No em dashes. Comments and commit messages
short and factual. A validation error reaches a user in plain words, never a library's.

## 10. Edge cases

Every app is checked against these before a release, and each has a test where it can. Added
28 Dec 2026 from a list of cases AI-built apps tend to miss.

**Input** (every form, server side as well as in the browser):
- Empty, whitespace-only and emoji text: trimmed, then refused if empty, with a plain message.
  An emoji or non-Latin name or username saves and shows correctly.
- Very long text (a 5,000 word note or bio): a server-side length cap on every text field,
  a clear message when over it, and long words wrap instead of widening the page.
- Password of only spaces is refused; spaces inside a password are kept as typed, never
  trimmed.
- Signing up or creating the same thing twice (double click, two tabs, same username in
  another case): one record, a plain "already exists" message, enforced by a unique index.
  Submit buttons disable while the request runs.
- Deleting a user, then creating one with the same name: works, and the new account sees
  none of the old one's data, passkeys or sessions.
- Private relay and plus emails (`name+tag@`, Apple's hide-my-email): accepted where an
  email is asked for. No app may need an email to sign in or recover (section 4).

**Time:** dates are stored as UTC instants, or as plain local dates where the thing is a
calendar day (a bill due date, a shift date). Shown in the app's configured time zone
(`TZ`, default `Australia/Perth`), never the server's or the browser's by accident. A test
covers a date near midnight and a month end.

**Two devices:** the same login in two browsers works. An edit made on one and then another
on a stale page does not silently undo the first (version or updated-at check, or last write
shown). Changing a password ends the other sessions.

**Connection:** on a slow or dropped connection, a request shows it is working, fails with a
plain message and a retry, and never saves twice. Live screens (sockets, HTMX polling)
reconnect by themselves. Pages work with throttled network (DevTools "Slow 3G").

**Screens:**
- Browser zoom at 200% and large system text: nothing cut off or overlapping, no sideways
  scroll at 320px wide.
- Phone in portrait and landscape, tablets, and wide desktop: the layout holds at each.
- Right-to-left text (Arabic) inside fields and lists shows in the right order (`dir="auto"`
  on user text) and does not break the layout. Full RTL translation is not needed.
- Dark mode per section 3.

**Browser permissions:** where an app asks for the camera, microphone, notifications or
location, saying no (or the device having none) shows what to do next and the rest of the app
keeps working.

**Back and refresh:** the back button or a refresh mid-flow (setup, a multi-step form,
sign-in code step) never submits twice or leaves a half-made record. First-run setup that is
quit part way can be started again cleanly.

Not applicable: payments (no app takes money), native-app items (airplane mode toggles,
rotation lock, foldable hinges) beyond the screen checks above.
