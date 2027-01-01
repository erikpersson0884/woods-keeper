# Woods Keeper
[![Last Commit][last-commit-shield]][last-commit-url]
[![Build Status][build-shield]][build-url]
[![Test Coverage][coverage-shield]][coverage-url]
[![Repo Size][repo-size-shield]][repo-size-url]
[![Author][author-shield]][author-url]

**Woods Keeper** is a lightweight, containerized management application designed to automate, monitor, and trigger updates for Docker stacks managed via **Portainer**. 

Built with **Python (Flask)**, **Shell scripting**, and **Docker**, it provides a web interface for tracking stack statuses and initiating individual or global stack redeployments. Python coordinates scheduling, queueing, and concurrency; the stack updater performs the Portainer redeployment.


![Homepage](docs/images/homepage.png)

---

## Features

* **Portainer Integration**: Direct integration via Portainer's REST API using API Keys.
* **Stack Discovery**: Dynamically fetches and lists all active stacks hosted on your target endpoint.
* **Granular Redeployments**:
  * Trigger updates across all managed stacks globally.
  * Trigger manual redeployments for individual stacks directly from the Web UI.
* **Stack Controls**: Start stopped stacks and stop running stacks from the dashboard. Global, scheduled, or manual updates can start a stopped stack again.
* **Scheduled Updates**: Enable recurring global update checks from the dashboard header.
* **Per-Stack Global Update Control**: Exclude selected stacks from global and scheduled updates while retaining manual updates with confirmation.
* **GitHub Container Deployments**: Detect GHCR repositories from stack Compose files and redeploy the matching stack after a signed image publication webhook.
* **Concurrent Updates**: Different stacks can update in parallel, with a maximum of three active updates. A second request for the same stack is queued and runs after the current update.
* **Standalone Safety**: Intelligently skips standalone containers not associated with a Docker Compose stack to prevent unexpected breakages.
* **Live Status & Logs**: Displays persistent, color-coded operation logs and execution statuses inside the browser. The latest 1,000 log lines are retained.
* **Appearance Settings**: The selected theme, dashboard style, and default dashboard stack layout (list or grid) are saved in the browser. The list is the default, and the theme also applies to the sign-in page.
* **Dashboard Content**: The global update box can be hidden in settings; it is shown by default. Hiding it does not disable scheduled updates.
  Per-stack inclusion indicators can also be hidden, with their switches controlled by a separate dependent setting.
* **Raspberry Pi Support**: Docker images are built for `linux/arm64` (aarch64 Raspberry Pi OS).

---

## Screenshots

| Dashboard | Items |
|---|---|
| ![Dashboard](docs/images/homepage-visible.png) | ![Items](docs/images/login.png) |
| Alternative Dashboard style | |
| ![Dashboard](docs/images/high-tech-dashboard.png) | |


## Architecture Overview

```
               ┌─────────────────────────────────────────────┐
               │             Woods Keeper App                │
               │                                             │
               │  ┌──────────────┐   ┌────────────────────┐  │
               │  │ Flask UI/API │──▶│ Scheduler & queue  │  │
               │  │   (app.py)   │   │  (max 3 workers)   │  │
               │  └──────┬───────┘   └─────────┬──────────┘  │
               │         │                     │             │
               │         │                     ▼             │
               │         │            ┌────────────────────┐ │
               │         └───────────▶│ stack-updater.sh   │ │
               │                      │ one stack per run  │ │
               │                      └─────────┬──────────┘ │
               └────────────────────────────────┼────────────┘
                                                │ Portainer API
                                                ▼
                                      ┌──────────────────────┐
                                      │      Portainer        │
                                      │ pull image + redeploy │
                                      └──────────────────────┘
```

---

## Quick Start & Deployment

### Prerequisites
* Docker & Docker Compose installed.
* Portainer instance running.
* Portainer API Key generated:
  1. In Portainer, go to **User Settings** (bottom-left avatar) -> **My Account**.
  2. Scroll down to **Access tokens** -> **Add access token**.
  3. Save the generated key (`ptr_...`).

### Deploying via Docker Compose / Portainer Stack

Add the following configuration to your Portainer stacks or run via Docker Compose:

```yaml
version: '3.8'

services:
  woods-keeper:
    image: ghcr.io/your-username/woods-keeper:latest
    container_name: woods-keeper
    restart: unless-stopped
    ports:
      - "127.0.0.1:5000:5000"
    environment:
      - PORTAINER_URL=https://<YOUR_PORTAINER_HOST>:9443
      - API_KEY=${API_KEY}
      - ADMIN_USERNAME=${ADMIN_USERNAME}
      - ADMIN_PASSWORD=${ADMIN_PASSWORD}
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - woods_keeper_data:/app/data

volumes:
  woods_keeper_data:
```

The port is bound to localhost by default. Put the application behind a TLS
reverse proxy or private VPN before making it available to other machines.
The repository's local Docker Compose configuration also exposes the app at
`http://localhost:3000`, alongside `http://localhost:5000`. When running
`python app.py` directly, set `PORT=3000` in `.env` to use port 3000 instead.

Copy `.env.example` to `.env` and replace the placeholder values before
starting the application. Do not commit `.env`; it may contain your Portainer
API key and dashboard password.

For local development, set `MOCK_DATA=true` in `.env` and restart the app.
The dashboard then uses example stacks and simulates updates without contacting
Portainer or running the updater. Mock schedules and logs are stored separately
in `data/mock/`, and template changes reload automatically. Authentication remains
enabled. Docker Compose still requires
the configured environment variables, which may be placeholders in mock mode.
Leave `MOCK_DATA` unset or set it to `false` for real deployments.

> **⚠️ Important Note on `PORTAINER_URL`:**
> Use an HTTPS Portainer URL. Woods Keeper rejects plain HTTP so the API key cannot be sent unencrypted. Do **not** use `localhost` or `127.0.0.1` unless Portainer is reachable there with a trusted HTTPS certificate.

---

## Environment Variables

| Variable | Required | Default | Description |
| :--- | :---: | :---: | :--- |
| `PORTAINER_URL` | **Yes** | *None* | Full HTTPS URL (including port) of your Portainer instance accessible from inside the container. |
| `ALLOW_INSECURE_PORTAINER_HTTP` | No | `false` | Set to `true` only when Portainer is reached over a trusted private network using plain HTTP. |
| `API_KEY` | **Yes** | *None* | Portainer Access Token (`ptr_...`) used for API authentication. |
| `ADMIN_USERNAME` | **Yes** | *None* | Username required for HTTP Basic authentication on update requests. |
| `ADMIN_PASSWORD` | **Yes** | *None* | Strong password required for HTTP Basic authentication on update requests. |
| `GITHUB_WEBHOOK_SECRET` | **Yes for webhook deployments** | *None* | Secret used to verify GitHub's `X-Hub-Signature-256` header. |
| `TZ` | No | `Europe/Stockholm` | Timezone used by shell-generated update logs. |
| `MOCK_DATA` | No | `false` | Use example stacks and simulated updates for local development. |

`PORTAINER_URL` must use HTTPS by default. To connect to an internal Portainer
HTTP endpoint, explicitly set:

```env
PORTAINER_URL=http://portainer:9000
ALLOW_INSECURE_PORTAINER_HTTP=true
```

Never enable this setting when Portainer traffic can cross an untrusted network;
the API key would be sent without transport encryption.

## SonarQube Analysis

The repository includes a GitHub Actions workflow at
`.github/workflows/sonarqube.yml`. It analyzes `app.py` and `stack-updater.sh`
on pushes to `main`, pull requests, and manual workflow runs.

Configure these GitHub repository secrets before enabling the workflow:

| Secret | Description |
| :--- | :--- |
| `SONAR_HOST_URL` | Base URL of the SonarQube server, for example `https://sonarqube.example.com` |
| `SONAR_TOKEN` | SonarQube user or project analysis token |

The project key is configured in `sonar-project.properties` as
`woods-keeper`. Create a project with that exact key in SonarQube, or update
that file and the workflow together if you use a different key.

The dashboard header includes a schedule control for global update checks. Choose
15 minutes, 1 hour, 6 hours, or once a day. The setting is stored in the
persistent `data` volume and is disabled by default.

---

## File Structure

```
.
├── app.py              # Flask server handling UI, routes, and API calls
├── config.py           # Environment configuration and validation
├── storage.py          # Runtime status and schedule persistence
├── templates/          # Login and dashboard HTML templates
├── static/              # Dashboard CSS and JavaScript assets
├── stack-updater.sh    # Core shell script redeploying stacks through Portainer
├── Dockerfile          # Multi-arch Docker container definition
├── data/               # Persistent data folder (holds status.json)
└── README.md           # Documentation
```

---

## API Endpoints

### 1. `GET /`
Renders the sign-in page for unauthenticated users and the primary web
dashboard after successful authentication.

### 2. `GET /api/data`
Returns JSON formatted status data, current execution logs, and an array of
all active Portainer stacks. Requires dashboard authentication.

**Response Example:**
```json
{
  "is_running": false,
  "last_run": "2026-10-28 21:58:33",
  "status": "Success",
  "logs": [
    "2026-10-28 21:58:40 update found: my-app:latest (stack: my-stack)",
    "2026-10-28 21:58:42 redeploying my-stack (stack 2, endpoint 1)"
  ],
  "stacks": [
    {
      "id": 1,
      "name": "portainer-stack",
      "endpoint_id": 1,
      "status": "Active"
    }
  ]
}
```

### 3. `POST /api/update`
Triggers an asynchronous update job.

This management endpoint requires HTTP Basic authentication using `ADMIN_USERNAME` and
`ADMIN_PASSWORD`. Expose the application only through HTTPS (or a private VPN); Basic
authentication must not be sent over plain HTTP.

**Request Body (Optional):**
```json
{
  "stack_id": 2
}
```
* If `stack_id` is provided, **only** that specific stack will be redeployed.
* If no body or an empty object `{}` is sent, a global update scan will run across all stacks.

Global and scheduled scans queue eligible stacks individually rather than holding a
single application-wide update lock. Manual and webhook-triggered stack updates take
priority over queued global work. Each stack update invokes `stack-updater.sh <stack_id>`,
which redeploys through Portainer with `pullImage: true`.

### 4. `POST /api/schedule`
Updates the persistent global update schedule. This management endpoint requires
the same HTTP Basic authentication as `/api/update`.

```json
{
  "enabled": true,
  "interval": "6h"
}
```

Supported intervals are `15m`, `1h`, `6h`, and `daily`. Scheduled runs perform
the same global update scan as the **Check & Update All Stacks Now** button.

Browser requests that change data use a session CSRF token. API clients using
HTTP Basic authentication may continue to call the management endpoints
directly without a session CSRF token.

Each stack has a global update switch in the stack list. When on, the stack is
included in global and scheduled scans; when off, it is skipped. Updating a
skipped stack manually requires confirmation before Portainer pulls new images.

### 5. `POST /api/webhooks/github`

Receives a GitHub `package` or `registry_package` webhook and asynchronously redeploys the
Portainer stack containing the matching GHCR image when a container image is
published or updated. Woods Keeper matches the GitHub repository or its
package path against GHCR image references in each stack's Compose
configuration; no manual repository mapping is required. This supports
nested image paths such as `ghcr.io/owner/repository/app`. The dashboard
displays detected repositories on each stack card. The endpoint does not use
dashboard authentication; it requires a valid
`X-Hub-Signature-256` generated with `GITHUB_WEBHOOK_SECRET`.

Only the following events are accepted for deployment:

* `X-GitHub-Event: package` or `registry_package`
* `action` is `published` or `updated`
* `package.package_type` is `container`
* `repository.full_name` or its package path matches a GHCR image in a stack

Configure the GitHub repository webhook as follows:

1. Set the Payload URL to `https://your-woods-keeper-host/api/webhooks/github`.
2. Select `application/json`.
3. Set the same random secret as `GITHUB_WEBHOOK_SECRET`.
4. Select **Let me select individual events**, then enable **Registry packages**
   (or **Packages** if that is the event GitHub shows for your registry).

Woods Keeper does not need to know the workflow name. Any workflow or process
that publishes or updates a container package can trigger the stack containing
the matching image.
The package event identifies the repository, package name, and tag, then
Portainer is asked to pull the configured stack's images. Repeated deliveries
for the same repository, package, and tag are ignored for 10 minutes to avoid
multiple redeployments from multi-platform image builds.

---

## Local Development & Building

Run the unit tests from the repository root with:

```bash
python3 -m unittest discover -s tests -v
```

The tests cover signed GitHub package webhooks, automatic GHCR repository
detection, ambiguous repository matches, and persistent update logs.

To build the image locally on your machine or Raspberry Pi:

```bash
# Clone the repository
git clone https://github.com/your-username/woods-keeper.git
cd woods-keeper

# Build the Docker image
docker build -t woods-keeper .

# Run locally
docker run -d \
  -p 127.0.0.1:5000:5000 \
  -e PORTAINER_URL="https://portainer.example.com:9443" \
  -e API_KEY="ptr_..." \
  -e ADMIN_USERNAME="admin" \
  -e ADMIN_PASSWORD="use-a-long-random-password" \
  -v /var/run/docker.sock:/var/run/docker.sock:ro \
  woods-keeper
```

# Author
<p align="center">
  <img src="https://github.com/erikpersson0884.png?size=100" alt="Erik Persson" width="100" height="100" />
  <br />
  <strong><a href="https://github.com/erikpersson0884">Erik Persson</a></strong><br />
  Creator &amp; Maintainer
</p>






<!-- Repo info Shields -->
[last-commit-shield]: https://img.shields.io/github/last-commit/erikpersson0884/woods-keeper/main?style=for-the-badge&cacheSeconds=30
[last-commit-url]: https://github.com/erikpersson0884/woods-keeper/commits/main

[repo-size-shield]: https://img.shields.io/github/repo-size/erikpersson0884/woods-keeper?style=for-the-badge&cacheSeconds=60
[repo-size-url]: https://github.com/erikpersson0884/woods-keeper

[author-shield]: https://img.shields.io/badge/Author-Erik%20Persson-purple?style=for-the-badge
[author-url]: https://github.com/erikpersson0884

[build-shield]: https://img.shields.io/github/actions/workflow/status/erikpersson0884/woods-keeper/docker-build.yml?branch=main&style=for-the-badge
[build-url]: https://github.com/erikpersson0884/woods-keeper/actions


<!-- Frameworks & Languages Shields -->
[vite-shield]: https://img.shields.io/badge/Vite-646CFF?logo=Vite&logoColor=white&style=for-the-badge
[react-shield]: https://img.shields.io/badge/React-61DAFB?logo=react&logoColor=white&style=for-the-badge
[vitest-shield]: https://img.shields.io/badge/Vitest-3E7CFF?logo=vitest&logoColor=white&style=for-the-badge
[docker-shield]: https://img.shields.io/badge/Docker-2496ED?logo=docker&logoColor=white&style=for-the-badge
[typescript-shield]: https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white&style=for-the-badge


<!-- Test Coverage Shields -->
[coverage-shield]: https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/erikpersson0884/woods-keeper/coverage/.github/coverage.json&style=for-the-badge&v=2
[coverage-url]: https://github.com/erikpersson0884/woods-keeper/actions