# ego-wall

**Self-hosted, zero-dependency AI Browser Screen Wall, REST API, MCP Server & Human-in-the-Loop (HITL) Console for [`ego(lite)`](https://github.com/citrolabs/ego-lite).**

[中文文档](./README_zh.md)

---

## Why `ego-wall`?

`ego(lite)` lets AI agents browse inside isolated **TaskSpaces** while inheriting your real logged-in browser state. **`ego-wall`** turns it into a full-featured, self-hosted control plane:

- **Ultra-Low-Latency Multi-Screen Wall**: End-to-end binary WebSocket (`Mac/Local Worker ⇄ Server ⇄ Browser <canvas>`) using `createImageBitmap` zero-queue rendering (~18–25 FPS, no base64/HTTP polling overhead).
- **Multi-Tab Per Space**: Switch, create (`+`), close (`×`), and auto-adopt `target="_blank"` tabs directly on every Screen Wall card or in Focus Mode.
- **Instant Remote Takeover**: Click, scroll, type, and forward shortcuts (`Cmd/Ctrl + C/V/A`) directly over raw CDP (`Input.dispatchMouseEvent` / `Input.insertText`).
- **Human-in-the-Loop (HITL) Escalation**: When an AI hits a login wall, QR code, 2FA, or CAPTCHA, it calls `POST /api/v1/spaces/:id/handoff` (or the MCP tool `ego_handoff_to_human`). The card lights up on your Screen Wall with a desktop notification; once you finish and click **Resume AI**, the AI automatically continues.
- **AI-Native Interfaces**: Built-in **REST API v1**, **OpenAPI 3.1** (`/api/v1/openapi.json`), **Zero-Dependency stdio MCP Server** (`ego-wall mcp`), and an agent **`SKILL.md`**.
- **Zero External Dependencies**: Pure Node.js (`>=22`), single lightweight process, light/dark minimalist UI.

---

## Architecture

```mermaid
flowchart LR
  AI["AI Agents / MCP Clients / Scripts"] -->|REST API v1 / MCP| S["ego-wall Server (Node.js)"]
  U["Human Browser (Screen Wall UI)"] <-->|Binary WS + Control| S
  S <-->|Full-Duplex Binary WS| W["Persistent ego-browser Worker"]
  W <-->|Local IPC / CDP| E["ego(lite) Desktop Browser"]
```

---

## Quick Start

### Prerequisites
- [ego(lite)](https://github.com/citrolabs/ego-lite) installed and running (`ego-browser skill` works in your terminal)
- Node.js `>= 22`

### Run locally

```bash
git clone https://github.com/Jovesong1/ego-wall.git
cd ego-wall
node ./bin/ego-wall.mjs --open
```

The server prints your one-click authenticated URL (auto-generating a `.token` file on first run):

```text
ego-wall listening on http://127.0.0.1:8787
Access URL: http://127.0.0.1:8787/?token=<YOUR_TOKEN>
```

### CLI Options

```bash
# Local only, no token required
node ./bin/ego-wall.mjs --no-auth --open

# Expose on LAN (with token auth)
node ./bin/ego-wall.mjs --host 0.0.0.0 --public-host 192.168.1.10 --port 8787

# Remote Linux host bridging to a Mac running ego(lite) via SSH wrapper
node ./bin/ego-wall.mjs --host 0.0.0.0 --public-host <LINUX_IP> --ego-bin /usr/local/bin/ego-browser
```

---

## Connect AI Agents (MCP)

Add `ego-wall` to **Claude Desktop**, **Cursor**, **Antigravity**, or any MCP client:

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
| `GET` | `/api/v1/spaces` | List all active TaskSpaces, tabs, and handoff state |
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
