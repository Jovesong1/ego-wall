#!/usr/bin/env node
import { spawn } from "node:child_process";

const args = process.argv.slice(2);

if (args.includes("-h") || args.includes("--help")) {
  console.log(`ego-wall — Self-hosted AI Browser Wall, REST API & MCP Server for ego(lite)

Usage:
  ego-wall [options]               Start the Screen Wall & REST API server
  ego-wall mcp [options]           Start the stdio MCP server (connects to ego-wall)

Server options:
  --port <port>                    HTTP/WS listen port (default: 8787, env: PORT)
  --host <host>                    Bind address (default: 127.0.0.1, env: HOST)
  --public-host <host>             Host reachable by ego-browser worker (default: 127.0.0.1, env: PUBLIC_HOST)
  --token <token>                  Bearer auth token (auto-generated in .token if omitted)
  --no-auth                        Disable auth (only allowed when --host is 127.0.0.1/localhost)
  --ego-bin <path>                 Path to ego-browser binary (auto-detected if omitted)
  --open                           Open the console in your default browser

MCP options:
  --url <baseUrl>                  ego-wall server URL (default: http://127.0.0.1:8787, env: EGO_WALL_URL)
  --token <token>                  Bearer token (default: read from .token or env: EGO_WALL_TOKEN)
`);
  process.exit(0);
}

function getFlag(name, fallback = "") {
  const idx = args.indexOf(name);
  if (idx >= 0 && idx + 1 < args.length) return args[idx + 1];
  const eq = args.find((a) => a.startsWith(name + "="));
  if (eq) return eq.slice(name.length + 1);
  return fallback;
}

if (args[0] === "mcp") {
  const url = getFlag("--url");
  const token = getFlag("--token");
  if (url) process.env.EGO_WALL_URL = url;
  if (token) process.env.EGO_WALL_TOKEN = token;
  await import("../mcp.mjs");
} else {
  const port = getFlag("--port");
  const host = getFlag("--host");
  const publicHost = getFlag("--public-host");
  const token = getFlag("--token");
  const egoBin = getFlag("--ego-bin");

  if (port) process.env.PORT = port;
  if (host) process.env.HOST = host;
  if (publicHost) process.env.PUBLIC_HOST = publicHost;
  if (token) process.env.EGO_WALL_TOKEN = token;
  if (egoBin) process.env.EGO_BIN = egoBin;
  if (args.includes("--no-auth")) process.env.EGO_WALL_NO_AUTH = "1";

  const { startServer } = await import("../server.mjs");
  const info = await startServer();

  if (args.includes("--open")) {
    const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
    const openArgs = process.platform === "win32" ? ["/c", "start", "", info.accessUrl] : [info.accessUrl];
    spawn(cmd, openArgs, { stdio: "ignore", detached: true }).unref();
  }
}
