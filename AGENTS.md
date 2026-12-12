# AGENTS.md

Instructions for AI coding agents (Antigravity, Claude Code, Cursor, Codex, etc.) operating on or using `ego-wall`.

## Project Overview

`ego-wall` is a zero-dependency Node.js (>=22) server that bridges Linux AI agents to `ego(lite)` running on macOS/Windows over SSH (or runs locally on macOS/Windows), providing:
- Full-duplex binary WebSocket live Screen Wall (`public/index.html`)
- REST API v1 + OpenAPI 3.1 (`server.mjs`)
- Zero-dependency stdio MCP Server (`mcp.mjs`)
- Persistent `ego-browser` CDP worker (`worker.mjs`)
- One-step Linux→Mac/Win SSH bridge setup (`scripts/setup-linux-bridge.sh`)

## Key Files

- `bin/ego-wall.mjs` — CLI entry point (`ego-wall` and `ego-wall mcp`)
- `server.mjs` — HTTP + RFC 6455 Binary WS server + REST API v1 + HITL state machine
- `worker.mjs` — Persistent script executed inside `ego-browser nodejs`
- `mcp.mjs` — Zero-dependency stdio JSON-RPC 2.0 MCP server
- `public/index.html` — Single-file frontend (Apple/Arc light & dark minimalist UI)
- `llms.txt` — Concise LLM-readable usage & API reference (also served at `GET /llms.txt`)
- `skills/ego-wall/SKILL.md` — Installable Agent Skill

## Rules & Verification

- Keep **zero external npm dependencies** (`node_modules` should not be required).
- Never commit `.token` or private LAN IPs / SSH key paths.
- After editing any `.mjs` file or `public/index.html`, verify syntax:
  ```bash
  node --check server.mjs worker.mjs mcp.mjs bin/ego-wall.mjs
  ```
- Test MCP server locally:
  ```bash
  printf '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n{"jsonrpc":"2.0","id":2,"method":"tools/list"}\n' \
    | node ./bin/ego-wall.mjs mcp
  ```
