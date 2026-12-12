# ego-wall

**Let Linux servers & AI agents remotely drive [`ego(lite)`](https://github.com/citrolabs/ego-lite) running on your macOS / Windows computer — with a live multi-screen wall, REST API, MCP Server, and Human-in-the-Loop (HITL) console.**

[中文文档](./README_zh.md)

---

## Screenshots

### Multi-Screen Wall (Multi-Tab Per Space)
![ego-wall Multi-Screen Wall](./docs/screenshots/ego-wall-1-wall.png)

### Focus Mode + Human-in-the-Loop (HITL) Takeover + Live Activity Feed
![ego-wall Focus Mode and HITL](./docs/screenshots/ego-wall-2-focus.png)

### Built-in REST API v1 & MCP Console
![ego-wall API Console](./docs/screenshots/ego-wall-3-api.png)

---

## The Problem `ego-wall` Solves

[`ego(lite)`](https://github.com/citrolabs/ego-lite) is a Chromium-based browser built for AI agents to reuse your real logged-in sessions (cookies, profiles, auth states) in isolated **TaskSpaces**. However:

1. **`ego(lite)` is a desktop app for macOS / Windows** and communicates strictly over local IPC (no remote debugging TCP port).
2. **Many AI coding agents & automation servers run on Linux** (Debian/Ubuntu workstations, homelabs, VPS, Docker, CI boxes) and cannot run `ego(lite)` natively.

**`ego-wall` bridges your Linux machine to `ego(lite)` on your Mac or Windows PC over SSH**, turning it into a shared, low-latency AI browser cluster that any Linux agent or remote client can control directly — while you watch every TaskSpace live in your browser and step in whenever login, 2FA, or CAPTCHA is needed.

> Also works in **local single-machine mode** directly on macOS / Windows.

---

## Architecture (Linux Host ⇄ Remote Mac/Windows `ego(lite)`)

```mermaid
flowchart LR
  subgraph Linux["Linux Host / AI Agent Server"]
    AI["AI Agents (Antigravity / Claude Code / Codex / MCP / Scripts)"]
    S["ego-wall Server (Node.js · Zero Deps)"]
    SSH["SSH Wrapper (/usr/local/bin/ego-browser)"]
    AI -->|"REST API v1 / MCP"| S
    S -->|"Spawn once via SSH"| SSH
  end

  subgraph Desktop["macOS / Windows Computer"]
    W["Persistent ego-browser Worker"]
    E["ego(lite) Desktop Browser (Real Logged-in Profile)"]
    SSH -.->|"SSH ControlMaster"| W
    W <-->|"Full-Duplex Binary WS (LAN / Tailscale)"| S
    W <-->|"Local IPC / CDP"| E
  end

  U["Any Browser (Live Screen Wall UI)"] <-->|"Binary WS + Remote Takeover"| S
```

---

## Key Features

- **Linux → macOS/Windows Remote `ego(lite)` Bridge**: Run your AI agents on Linux while transparently driving `ego(lite)` on a remote Mac or Windows desktop with your real logged-in sessions — without exposing insecure Chromium debug ports.
- **Ultra-Low-Latency Multi-Screen Wall**: Full-duplex binary WebSocket + `<canvas>` (`createImageBitmap`) zero-queue rendering (**18–25 FPS**, ~50ms frame latency, no HTTP polling or Base64 overhead).
- **Multi-Tab Per Space**: Switch, create (`+`), close (`×`), and auto-adopt `target="_blank"` tabs directly on every Screen Wall card or in Focus Mode.
- **Instant Remote Takeover**: Click, scroll, type, navigate (`Back / Forward / Reload`), and forward shortcuts (`Cmd/Ctrl + C/V/A`) directly over raw CDP.
- **Human-in-the-Loop (HITL) Escalation**: When a Linux AI agent hits a login wall, QR code, 2FA, or CAPTCHA, it calls `POST /api/v1/spaces/:id/handoff` (or MCP tool `ego_handoff_to_human`). The card highlights on your Screen Wall with a desktop notification; once you finish and click **Resume AI**, the agent continues automatically.
- **AI-Native Interfaces**: Built-in **REST API v1**, **OpenAPI 3.1** (`/api/v1/openapi.json`), **Zero-Dependency stdio MCP Server** (`ego-wall mcp`), and an agent **`SKILL.md`**.
- **Zero External Dependencies**: Pure Node.js (`>=22`), no `npm install` required.

---

## Quick Start: Linux Calling Remote Mac/Windows `ego(lite)`

### Step 1: Prepare your Mac (or Windows) running `ego(lite)`
1. Install and launch [ego(lite)](https://github.com/citrolabs/ego-lite) and verify `ego-browser skill` works locally.
2. Enable SSH (macOS: **System Settings → General → Sharing → Remote Login**; Windows: **OpenSSH Server**) and configure passwordless SSH login from your Linux machine.

### Step 2: Create the SSH Wrapper on Linux (`/usr/local/bin/ego-browser`)

```bash
cat <<'EOF' | sudo tee /usr/local/bin/ego-browser >/dev/null
#!/usr/bin/env bash
set -euo pipefail

SSH_KEY="${EGO_SSH_KEY:-$HOME/.ssh/id_ed25519}"
SSH_HOST="${EGO_SSH_HOST:-user@<MAC_OR_WIN_IP>}"
REMOTE_BIN="${EGO_REMOTE_BIN:-/Users/<user>/.local/bin/ego-browser}"
CTRL_SOCK="${EGO_SSH_CTRL:-/tmp/ego-browser-ssh.sock}"

remote_cmd=$(printf '%q' "$REMOTE_BIN")
for arg in "$@"; do
  remote_cmd+=" $(printf '%q' "$arg")"
done

exec ssh -T \
  -i "$SSH_KEY" \
  -o BatchMode=yes \
  -o ConnectTimeout=10 \
  -o ServerAliveInterval=30 \
  -o ControlMaster=auto \
  -o ControlPath="$CTRL_SOCK" \
  -o ControlPersist=10m \
  "$SSH_HOST" \
  "$remote_cmd"
EOF
sudo chmod +x /usr/local/bin/ego-browser

# Verify Linux can call remote ego(lite)
ego-browser skill | tail -n 3
```

### Step 3: Start `ego-wall` on Linux

```bash
git clone https://github.com/Jovesong1/ego-wall.git
cd ego-wall
node ./bin/ego-wall.mjs --host 0.0.0.0 --public-host <LINUX_LAN_OR_TAILSCALE_IP> --port 8787
```

> `--public-host` must be the Linux IP reachable from your Mac/Windows machine (LAN or Tailscale) so the remote `ego-browser` worker can stream binary WebSocket frames directly back to Linux.

First launch auto-generates a `.token` file and prints your access URL:

```text
ego-wall listening on http://0.0.0.0:8787
Access URL: http://<LINUX_IP>:8787/?token=<YOUR_TOKEN>
```

### Local Mode (Directly on macOS / Windows)

If you run `ego-wall` on the same Mac/Windows machine as `ego(lite)`:

```bash
node ./bin/ego-wall.mjs --open
# Or without auth on localhost only:
node ./bin/ego-wall.mjs --no-auth --open
```

---

## Connect AI Agents (MCP)

Add `ego-wall` to **Claude Desktop**, **Cursor**, **Antigravity**, **Windsurf**, or any MCP client on Linux (or any machine on your network):

```json
{
  "mcpServers": {
    "ego-wall": {
      "command": "node",
      "args": ["/path/to/ego-wall/bin/ego-wall.mjs", "mcp", "--url", "http://127.0.0.1:8787"],
      "env": {
        "EGO_WALL_TOKEN": "<YOUR_TOKEN>"
      }
    }
  }
}
```

Exposed MCP tools: `ego_list_spaces`, `ego_create_space`, `ego_close_space`, `ego_navigate`, `ego_snapshot`, `ego_screenshot`, `ego_act`, `ego_handoff_to_human`.

---

## REST API v1

All endpoints accept `Authorization: Bearer <TOKEN>`. Full OpenAPI 3.1 schema is served at `GET /api/v1/openapi.json`.

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Worker status, active spaces, FPS, uptime |
| `GET` | `/api/v1/spaces` | List all active TaskSpaces, multi-tab state, and handoff status |
| `POST` | `/api/v1/spaces` | Create a new TaskSpace (`{ name, url }`) |
| `DELETE` | `/api/v1/spaces/:id` | Close and clean up a TaskSpace |
| `POST` | `/api/v1/spaces/:id/tabs` | Open a new tab (`{ url }`) |
| `POST` | `/api/v1/spaces/:id/navigate` | Navigate (`{ url, label? }`) |
| `POST` | `/api/v1/spaces/:id/snapshot` | Semantic DOM snapshot (`{ scope?, label? }`) |
| `POST` | `/api/v1/spaces/:id/screenshot` | Base64 JPEG/PNG screenshot |
| `POST` | `/api/v1/spaces/:id/act` | `click`, `fill`, `type`, `press`, `wheel`, `eval`, `waitForSelector`, `back`, `forward`, `reload` |
| `POST` | `/api/v1/spaces/:id/handoff` | Request Human-in-the-Loop takeover (`{ reason, wait: true }`) |
| `POST` | `/api/v1/spaces/:id/resume` | Hand control back to AI |
| `GET` | `/api/v1/logs` | Live AI & human activity feed |

---

## License

[MIT](./LICENSE)
