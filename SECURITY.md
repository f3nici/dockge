# Security

Dockge drives the host's Docker socket, so an account on it is as good as
root on that host. Reports of a weakness are welcome.

## Reporting a vulnerability

Please report it privately, not in a public issue: on GitHub, open
**Security**, then **Report a vulnerability**
(<https://github.com/f3nici/dockge/security/advisories/new>). Include the
version (*Settings → About*, or `/api/health`), what you did and what happened.

A weakness that is also in upstream Dockge can be reported there too, at
<https://github.com/louislam/dockge/security/advisories/new>.

A fix goes out as a new release, and the advisory is published once it is out.

## Supported versions

Only the newest release (`latest` on `ghcr.io/f3nici/dockge`, mirrored to
Docker Hub as `f3nici/dockge`) gets fixes. `beta` is the newest change merged
to `master` and is not a release.

## Scope

Dockge is meant to run on a private network, or behind a reverse proxy with
HTTPS. The container runs as root on purpose (see
[docs/10-decisions.md](docs/10-decisions.md)); that it can reach the Docker
socket is how it works, not a weakness. Anything that lets someone without an
account or a valid API key reach it is in scope.
