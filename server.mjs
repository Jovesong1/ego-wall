import http from "node:http";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildWorkerScript } from "./worker.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const STARTED_AT = Date.now();

function detectEgoBin() {
  if (process.env.EGO_BIN) return process.env.EGO_BIN;
  const candidates = [
    path.join(os.homedir(), ".local", "bin", "ego-browser"),
    "/usr/local/bin/ego-browser",
    "/opt/homebrew/bin/ego-browser",
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return "ego-browser";
}

function loadOrCreateToken(tokenFile) {
  if (process.env.EGO_WALL_TOKEN || process.env.EGO_VIEWER_TOKEN) {
    return (process.env.EGO_WALL_TOKEN || process.env.EGO_VIEWER_TOKEN).trim();
  }
  if (fs.existsSync(tokenFile)) {
    const t = fs.readFileSync(tokenFile, "utf8").trim();
    if (t) return t;
  }
  const t = crypto.randomBytes(16).toString("hex");
  fs.writeFileSync(tokenFile, t + "\n", { mode: 0o600 });
  return t;
}

// ---------------------------------------------------------------------------
// Minimal Zero-Dependency RFC 6455 WebSocket Connection
// ---------------------------------------------------------------------------
class WsConn {
  constructor(socket) {
    this.socket = socket;
    this.socket.setNoDelay(true);
    this.closed = false;
    this.buf = Buffer.alloc(0);
    this.fragOpcode = 0;
    this.fragChunks = [];
    this.onMessage = null;
    this.onClose = null;

    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("close", () => this._cleanup());
    socket.on("error", () => this._cleanup());
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    if (this.onClose) this.onClose();
  }

  _onData(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    while (this.buf.length >= 2) {
      const b0 = this.buf[0];
      const b1 = this.buf[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let offset = 2;

      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        const hi = this.buf.readUInt32BE(2);
        const lo = this.buf.readUInt32BE(6);
        len = hi * 0x100000000 + lo;
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + len) return;

      const payload = Buffer.allocUnsafe(len);
      if (masked) {
        const mask = this.buf.subarray(offset, offset + 4);
        const src = this.buf.subarray(offset + 4, offset + 4 + len);
        for (let i = 0; i < len; i++) payload[i] = src[i] ^ mask[i & 3];
      } else {
        this.buf.copy(payload, 0, offset, offset + len);
      }
      this.buf = this.buf.subarray(offset + maskLen + len);

      if (opcode === 0x8) return this.close();
      if (opcode === 0x9) {
        this._sendRaw(0x0a, payload);
        continue;
      }
      if (opcode === 0x0a) continue;

      if (opcode !== 0) {
        if (fin) {
          if (this.onMessage) this.onMessage(payload, opcode === 0x2);
        } else {
          this.fragOpcode = opcode;
          this.fragChunks = [payload];
        }
      } else {
        this.fragChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragChunks);
          const isBin = this.fragOpcode === 0x2;
          this.fragChunks = [];
          this.fragOpcode = 0;
          if (this.onMessage) this.onMessage(full, isBin);
        }
      }
    }
  }

  _sendRaw(opcode, dataBuf) {
    if (this.closed || !this.socket.writable) return false;
    const len = dataBuf.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeUInt32BE(Math.floor(len / 0x100000000), 2);
      header.writeUInt32BE(len >>> 0, 6);
    }
    this.socket.write(header);
    if (len > 0) this.socket.write(dataBuf);
    return true;
  }

  sendText(obj) {
    const str = typeof obj === "string" ? obj : JSON.stringify(obj);
    return this._sendRaw(0x1, Buffer.from(str, "utf8"));
  }

  sendBinary(buf) {
    if (this.socket.writableLength > 512 * 1024) return false;
    return this._sendRaw(0x2, buf);
  }

  close() {
    if (this.closed) return;
    this._sendRaw(0x8, Buffer.alloc(0));
    this.socket.end();
    this._cleanup();
  }
}

function upgradeToWs(req, socket) {
  const key = req.headers["sec-websocket-key"];
  if (!key) {
    socket.destroy();
    return null;
  }
  const accept = crypto
    .createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
  );
  return new WsConn(socket);
}

// ---------------------------------------------------------------------------
// Minimalist Token Login Page (Apple Light Style)
// ---------------------------------------------------------------------------
const LOGIN_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ego · 访问验证</title>
<style>
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    background: #f5f5f7; color: #1d1d1f;
    font: 14px/1.5 -apple-system, BlinkMacSystemFont, "SF Pro Display", "Inter", "PingFang SC", sans-serif;
    display: grid; place-items: center; padding: 24px;
    -webkit-font-smoothing: antialiased;
  }
  .card {
    width: 360px; max-width: 100%; background: #fff;
    border: 1px solid rgba(0,0,0,0.07); border-radius: 20px;
    padding: 32px 28px;
    box-shadow: 0 2px 6px rgba(0,0,0,0.04), 0 16px 40px rgba(0,0,0,0.05);
    text-align: center;
  }
  .logo {
    width: 40px; height: 40px; margin: 0 auto 14px; border-radius: 11px;
    background: #1d1d1f; color: #fff; display: grid; place-items: center;
    font-weight: 600; font-size: 19px;
  }
  h1 { margin: 0 0 6px; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; }
  p { margin: 0 0 22px; font-size: 13px; color: #6e6e73; }
  input {
    width: 100%; height: 40px; padding: 0 14px; border-radius: 10px;
    border: 1px solid rgba(0,0,0,0.14); background: #f2f2f5;
    font-size: 13.5px; color: #1d1d1f; outline: none; margin-bottom: 12px;
    transition: all 0.15s;
  }
  input:focus { background: #fff; border-color: #0071e3; box-shadow: 0 0 0 3px rgba(0,113,227,0.14); }
  button {
    width: 100%; height: 40px; border-radius: 10px; border: none;
    background: #0071e3; color: #fff; font-size: 14px; font-weight: 500;
    cursor: pointer; transition: background 0.15s;
  }
  button:hover { background: #0077ed; }
  .err { color: #ff3b30; font-size: 12.5px; margin-top: 10px; min-height: 18px; }
</style>
</head>
<body>
  <form class="card" id="f">
    <div class="logo">e</div>
    <h1>ego AI Browser Wall</h1>
    <p>请输入访问 Token 以进入屏幕墙控制台</p>
    <input id="tok" type="password" placeholder="Bearer Token" autofocus required />
    <button type="submit">进入控制台</button>
    <div class="err" id="err"></div>
  </form>
<script>
document.getElementById("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const token = document.getElementById("tok").value.trim();
  const r = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token }),
  });
  if (r.ok) location.href = "/";
  else document.getElementById("err").textContent = "Token 无效，请检查后重试";
});
</script>
</body>
</html>`;

// ---------------------------------------------------------------------------
// OpenAPI 3.1 Specification Generator
// ---------------------------------------------------------------------------
function buildOpenApiSpec(baseUrl) {
  return {
    openapi: "3.1.0",
    info: {
      title: "ego-wall AI Browser Control Plane API",
      version: "1.0.0",
      description:
        "Self-hosted REST API to control real logged-in Chromium spaces via ego(lite), with live Screen Wall monitoring and Human-in-the-Loop (HITL) escalation.",
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: {
        bearerAuth: { type: "http", scheme: "bearer" },
      },
    },
    security: [{ bearerAuth: [] }],
    paths: {
      "/api/v1/health": { get: { summary: "Health and live telemetry", responses: { 200: { description: "OK" } } } },
      "/api/v1/spaces": {
        get: { summary: "List active AI browser spaces", responses: { 200: { description: "Spaces list" } } },
        post: {
          summary: "Create a new AI browser space",
          requestBody: {
            content: { "application/json": { schema: { type: "object", properties: { name: { type: "string" }, url: { type: "string" } } } } },
          },
          responses: { 200: { description: "Created space" } },
        },
      },
      "/api/v1/spaces/{id}": {
        delete: {
          summary: "Close a space",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          responses: { 200: { description: "Closed" } },
        },
      },
      "/api/v1/spaces/{id}/tabs": {
        post: {
          summary: "Open a new tab in a space",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          requestBody: { content: { "application/json": { schema: { type: "object", properties: { url: { type: "string" } } } } } },
          responses: { 200: { description: "Tab created" } },
        },
      },
      "/api/v1/spaces/{id}/navigate": {
        post: {
          summary: "Navigate to a URL",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          requestBody: {
            required: true,
            content: { "application/json": { schema: { type: "object", required: ["url"], properties: { url: { type: "string" }, label: { type: "string" } } } } },
          },
          responses: { 200: { description: "Navigated" } },
        },
      },
      "/api/v1/spaces/{id}/snapshot": {
        post: {
          summary: "Capture semantic DOM accessibility snapshot",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    scope: { type: "string", enum: ["only_within_viewport", "full_page", "subtree"] },
                    label: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { 200: { description: "Snapshot returned" } },
        },
      },
      "/api/v1/spaces/{id}/screenshot": {
        post: {
          summary: "Capture JPEG/PNG screenshot as base64",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          requestBody: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { format: { type: "string", enum: ["jpeg", "png"] }, quality: { type: "integer" }, label: { type: "string" } } },
              },
            },
          },
          responses: { 200: { description: "Screenshot returned" } },
        },
      },
      "/api/v1/spaces/{id}/act": {
        post: {
          summary: "Execute browser action (click, fill, type, press, wheel, eval, waitForSelector, back, forward, reload)",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["action"],
                  properties: {
                    action: { type: "string" },
                    label: { type: "string" },
                    selector: { type: "string" },
                    value: { type: "string" },
                    text: { type: "string" },
                    key: { type: "string" },
                    x: { type: "number" },
                    y: { type: "number" },
                    dx: { type: "number" },
                    dy: { type: "number" },
                    expression: { type: "string" },
                  },
                },
              },
            },
          },
          responses: { 200: { description: "Action completed" } },
        },
      },
      "/api/v1/spaces/{id}/handoff": {
        post: {
          summary: "Request Human-in-the-Loop takeover on the Screen Wall",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          requestBody: {
            content: {
              "application/json": {
                schema: { type: "object", properties: { reason: { type: "string" }, wait: { type: "boolean" }, timeoutMs: { type: "integer" } } },
              },
            },
          },
          responses: { 200: { description: "Handoff registered or resumed" } },
        },
      },
      "/api/v1/spaces/{id}/resume": {
        post: {
          summary: "Resume AI control after human takeover",
          parameters: [{ name: "id", in: "path", required: true, schema: { type: "integer" } }],
          responses: { 200: { description: "Resumed" } },
        },
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Main Server Factory
// ---------------------------------------------------------------------------
export function startServer() {
  const PORT = Number(process.env.PORT || 8787);
  const HOST = process.env.HOST || "127.0.0.1";
  const PUBLIC_HOST = process.env.PUBLIC_HOST || (HOST === "0.0.0.0" ? "127.0.0.1" : HOST);
  const EGO_BIN = detectEgoBin();
  const IS_LOCAL_ONLY = HOST === "127.0.0.1" || HOST === "localhost";
  const NO_AUTH = process.env.EGO_WALL_NO_AUTH === "1" && IS_LOCAL_ONLY;
  const TOKEN_FILE = path.join(__dirname, ".token");
  const TOKEN = NO_AUTH ? "" : loadOrCreateToken(TOKEN_FILE);
  const INTERNAL_SECRET = crypto.randomBytes(24).toString("hex");
  const BASE_URL = `http://${PUBLIC_HOST}:${PORT}`;

  const state = {
    spaces: [],
    lastFrames: new Map(),
    handoffs: new Map(),
    logs: [],
    fps: 0,
    frameCount: 0,
    fpsWindowStart: Date.now(),
    workerWs: null,
  };

  const browserClients = new Set();
  const pendingRpc = new Map();
  let nextRpcId = 1;

  function addLog(entry) {
    const item = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      ts: Date.now(),
      actor: entry.actor || "ai",
      spaceId: entry.spaceId ?? null,
      action: entry.action || "",
      detail: entry.detail || "",
      ms: entry.ms ?? null,
      ok: entry.ok !== false,
    };
    state.logs.unshift(item);
    if (state.logs.length > 100) state.logs.length = 100;
    const msg = JSON.stringify({ type: "log", item });
    for (const ws of browserClients) ws.sendText(msg);
    return item;
  }

  function enrichedSpaces() {
    return state.spaces.map((s) => {
      const ho = state.handoffs.get(s.spaceId);
      return {
        ...s,
        handoff: ho ? { active: true, reason: ho.reason, since: ho.since } : null,
      };
    });
  }

  // Multi-client union subscription: Wall viewers see all spaces, Focus viewers get HQ on their space
  function syncWorkerConfig() {
    if (!state.workerWs || state.workerWs.closed) return;
    let hasWallViewer = false;
    const focused = new Set();
    for (const c of browserClients) {
      if (c.focusSpaceId) focused.add(c.focusSpaceId);
      else hasWallViewer = true;
    }
    state.workerWs.sendText({
      type: "config",
      active: browserClients.size > 0,
      subscribedIds: hasWallViewer ? null : [...focused],
      highQualityIds: [...focused],
    });
  }

  function broadcastMeta() {
    const msg = JSON.stringify({
      type: "meta",
      spaces: enrichedSpaces(),
      fps: state.fps,
      workerConnected: Boolean(state.workerWs && !state.workerWs.closed),
    });
    for (const ws of browserClients) ws.sendText(msg);
  }

  function broadcastFrame(binBuf) {
    if (binBuf.length < 4) return;
    const spaceId = binBuf.readUInt32BE(0);
    state.lastFrames.set(spaceId, binBuf);

    state.frameCount++;
    const now = Date.now();
    const elapsed = now - state.fpsWindowStart;
    if (elapsed >= 1000) {
      state.fps = Math.round((state.frameCount * 1000) / elapsed);
      state.frameCount = 0;
      state.fpsWindowStart = now;
      broadcastMeta();
    }

    for (const ws of browserClients) {
      if (ws.focusSpaceId && ws.focusSpaceId !== spaceId) continue;
      ws.sendBinary(binBuf);
    }
  }

  function callWorkerRpc(payload, timeoutMs = 25000) {
    return new Promise((resolve, reject) => {
      if (!state.workerWs || state.workerWs.closed) {
        return reject(new Error("Worker is not connected"));
      }
      const reqId = "rpc_" + nextRpcId++;
      const timer = setTimeout(() => {
        pendingRpc.delete(reqId);
        reject(new Error(`RPC ${payload.type} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      pendingRpc.set(reqId, { resolve, reject, timer });
      state.workerWs.sendText({ type: "cmd", reqId, payload });
    });
  }

  function triggerHandoff(spaceId, reason) {
    const sid = Number(spaceId);
    let ho = state.handoffs.get(sid);
    if (!ho) {
      ho = { reason: reason || "需要人工接管操作", since: Date.now(), waiters: new Set() };
      state.handoffs.set(sid, ho);
    } else {
      ho.reason = reason || ho.reason;
    }
    addLog({ actor: "ai", spaceId: sid, action: "handoff", detail: ho.reason });
    broadcastMeta();
    return ho;
  }

  function resolveHandoff(spaceId, actor = "human") {
    const sid = Number(spaceId);
    const ho = state.handoffs.get(sid);
    if (!ho) return false;
    state.handoffs.delete(sid);
    for (const fn of ho.waiters) fn({ resumed: true, spaceId: sid, resumedAt: Date.now() });
    ho.waiters.clear();
    addLog({ actor, spaceId: sid, action: "resume", detail: "已交回给 AI 继续执行" });
    broadcastMeta();
    return true;
  }

  let workerProc = null;
  function startWorker() {
    const child = spawn(EGO_BIN, ["nodejs"], { stdio: ["pipe", "pipe", "pipe"] });
    workerProc = child;
    child.on("close", () => {
      if (workerProc === child) setTimeout(startWorker, 600);
    });
    child.on("error", () => {
      if (workerProc === child) setTimeout(startWorker, 1500);
    });
    const wsUrl = `ws://${PUBLIC_HOST}:${PORT}/internal/ws?secret=${encodeURIComponent(INTERNAL_SECRET)}`;
    child.stdin.write(buildWorkerScript({ wsUrl }));
    child.stdin.end();
  }

  function parseCookies(req) {
    const out = {};
    const raw = req.headers.cookie || "";
    for (const part of raw.split(";")) {
      const idx = part.indexOf("=");
      if (idx > 0) out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
    return out;
  }

  function isAuthorized(req, urlObj) {
    if (NO_AUTH) return "no-auth";
    const qToken = urlObj.searchParams.get("token");
    if (qToken && qToken === TOKEN) return "query";
    const auth = req.headers.authorization || "";
    if (auth === `Bearer ${TOKEN}`) return "header";
    const cookies = parseCookies(req);
    if (cookies.ego_viewer_token === TOKEN) return "cookie";
    return null;
  }

  function sendJson(res, status, obj) {
    res.writeHead(status, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify(obj));
  }

  function readJson(req, maxBytes = 2 * 1024 * 1024) {
    return new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on("data", (c) => {
        size += c.length;
        if (size > maxBytes) {
          reject(new Error("Payload too large"));
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on("end", () => {
        try {
          const s = Buffer.concat(chunks).toString("utf8");
          resolve(s ? JSON.parse(s) : {});
        } catch {
          reject(new Error("Invalid JSON"));
        }
      });
      req.on("error", reject);
    });
  }

  async function handleApiV1(req, res, urlObj) {
    const p = urlObj.pathname;
    const method = req.method;

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
        "Access-Control-Allow-Headers": "Authorization,Content-Type",
      });
      return res.end();
    }

    if (method === "GET" && p === "/api/v1/openapi.json") {
      return sendJson(res, 200, buildOpenApiSpec(BASE_URL));
    }

    if (method === "GET" && p === "/api/v1/health") {
      return sendJson(res, 200, {
        ok: true,
        workerConnected: Boolean(state.workerWs && !state.workerWs.closed),
        activeSpaces: state.spaces.length,
        handoffCount: state.handoffs.size,
        fps: state.fps,
        viewers: browserClients.size,
        uptimeSec: Math.round((Date.now() - STARTED_AT) / 1000),
        baseUrl: BASE_URL,
      });
    }

    if (method === "GET" && p === "/api/v1/logs") {
      return sendJson(res, 200, { ok: true, logs: state.logs });
    }

    if (method === "GET" && p === "/api/v1/spaces") {
      return sendJson(res, 200, { ok: true, spaces: enrichedSpaces() });
    }

    if (method === "POST" && p === "/api/v1/spaces") {
      const t0 = Date.now();
      try {
        const body = await readJson(req);
        const data = await callWorkerRpc({
          type: "createSpace",
          name: body.name || `agent-${Date.now()}`,
          url: body.url || "",
          timeout: body.timeout,
        });
        addLog({ actor: "ai", spaceId: data.spaceId, action: "create", detail: body.url || data.name, ms: Date.now() - t0 });
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        addLog({ actor: "ai", action: "create", detail: err.message, ms: Date.now() - t0, ok: false });
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    const m = p.match(/^\/api\/v1\/spaces\/(\d+)(?:\/([a-zA-Z]+))?$/);
    if (!m) return sendJson(res, 404, { ok: false, error: "Not found" });
    const spaceId = Number(m[1]);
    const sub = m[2] || "";

    if (method === "DELETE" && !sub) {
      const t0 = Date.now();
      try {
        state.handoffs.delete(spaceId);
        const data = await callWorkerRpc({ type: "closeSpace", spaceId });
        addLog({ actor: "ai", spaceId, action: "close", detail: `Space #${spaceId}`, ms: Date.now() - t0 });
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && sub === "tabs") {
      const t0 = Date.now();
      try {
        const body = await readJson(req);
        const data = await callWorkerRpc({ type: "newTab", spaceId, url: body.url || "" });
        addLog({ actor: "ai", spaceId, action: "newTab", detail: body.url || data.label, ms: Date.now() - t0 });
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && sub === "navigate") {
      const t0 = Date.now();
      try {
        const body = await readJson(req);
        if (!body.url) return sendJson(res, 400, { ok: false, error: "Missing url" });
        const data = await callWorkerRpc({ type: "navigate", spaceId, label: body.label, url: body.url, timeout: body.timeout });
        addLog({ actor: "ai", spaceId, action: "navigate", detail: body.url, ms: Date.now() - t0 });
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        addLog({ actor: "ai", spaceId, action: "navigate", detail: err.message, ms: Date.now() - t0, ok: false });
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && sub === "snapshot") {
      const t0 = Date.now();
      try {
        const body = await readJson(req);
        const data = await callWorkerRpc({ type: "snapshot", spaceId, label: body.label, scope: body.scope, root: body.root });
        addLog({ actor: "ai", spaceId, action: "snapshot", detail: body.scope || "viewport", ms: Date.now() - t0 });
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && sub === "screenshot") {
      const t0 = Date.now();
      try {
        const body = await readJson(req);
        const data = await callWorkerRpc({
          type: "screenshot",
          spaceId,
          label: body.label,
          format: body.format,
          quality: body.quality,
        });
        addLog({ actor: "ai", spaceId, action: "screenshot", detail: data.format, ms: Date.now() - t0 });
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && sub === "act") {
      const t0 = Date.now();
      try {
        const body = await readJson(req);
        const action = body.action || body.type;
        if (!action) return sendJson(res, 400, { ok: false, error: "Missing action" });
        const data = await callWorkerRpc({ ...body, type: action, spaceId });
        const detail = body.selector || body.text || body.key || (body.x != null ? `(${body.x}, ${body.y})` : "");
        addLog({ actor: "ai", spaceId, action, detail: String(detail).slice(0, 60), ms: Date.now() - t0 });
        return sendJson(res, 200, { ok: true, ...data });
      } catch (err) {
        addLog({ actor: "ai", spaceId, action: "act", detail: err.message, ms: Date.now() - t0, ok: false });
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && sub === "handoff") {
      try {
        const body = await readJson(req);
        const ho = triggerHandoff(spaceId, body.reason || "需要人工接管（如登录或验证）");
        if (!body.wait) {
          return sendJson(res, 200, { ok: true, spaceId, handoff: { active: true, reason: ho.reason, since: ho.since } });
        }
        const timeoutMs = Math.min(600000, Math.max(5000, Number(body.timeoutMs || 180000)));
        const result = await new Promise((resolve) => {
          const timer = setTimeout(() => {
            ho.waiters.delete(onResume);
            resolve({ ok: false, timedOut: true, spaceId });
          }, timeoutMs);
          function onResume(resObj) {
            clearTimeout(timer);
            resolve({ ok: true, ...resObj });
          }
          ho.waiters.add(onResume);
        });
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: err.message });
      }
    }

    if (method === "POST" && sub === "resume") {
      const ok = resolveHandoff(spaceId, "human");
      return sendJson(res, 200, { ok, spaceId });
    }

    return sendJson(res, 404, { ok: false, error: "Unknown endpoint" });
  }

  const INDEX_PATH = path.join(__dirname, "public", "index.html");
  const LLMS_PATH = path.join(__dirname, "llms.txt");

  const server = http.createServer(async (req, res) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (req.method === "GET" && urlObj.pathname === "/llms.txt" && fs.existsSync(LLMS_PATH)) {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(fs.readFileSync(LLMS_PATH, "utf8"));
    }

    if (req.method === "OPTIONS" && urlObj.pathname.startsWith("/api/")) {
      return handleApiV1(req, res, urlObj);
    }

    // Login endpoint for minimalist token login screen
    if (req.method === "POST" && urlObj.pathname === "/api/login") {
      try {
        const body = await readJson(req);
        if (NO_AUTH || (body.token && body.token === TOKEN)) {
          res.writeHead(200, {
            "Content-Type": "application/json",
            "Set-Cookie": `ego_viewer_token=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Lax`,
          });
          return res.end(JSON.stringify({ ok: true }));
        }
        return sendJson(res, 401, { ok: false, error: "Invalid token" });
      } catch {
        return sendJson(res, 400, { ok: false });
      }
    }

    const authVia = isAuthorized(req, urlObj);
    if (!authVia) {
      if (urlObj.pathname.startsWith("/api/")) {
        return sendJson(res, 401, { ok: false, error: "Unauthorized" });
      }
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(LOGIN_HTML);
    }

    if (urlObj.pathname.startsWith("/api/v1/")) {
      return handleApiV1(req, res, urlObj);
    }

    if (req.method === "GET" && urlObj.pathname === "/api/bootstrap") {
      return sendJson(res, 200, {
        baseUrl: BASE_URL,
        token: TOKEN,
        noAuth: NO_AUTH,
        spaces: enrichedSpaces(),
        logs: state.logs,
        fps: state.fps,
      });
    }

    if (req.method === "GET" && urlObj.pathname === "/") {
      const headers = {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      };
      if (authVia === "query" && TOKEN) {
        headers["Set-Cookie"] = `ego_viewer_token=${encodeURIComponent(TOKEN)}; Path=/; HttpOnly; SameSite=Lax`;
      }
      res.writeHead(200, headers);
      return res.end(fs.readFileSync(INDEX_PATH, "utf8"));
    }

    res.writeHead(404);
    res.end("Not Found");
  });

  server.on("upgrade", (req, socket) => {
    const urlObj = new URL(req.url, `http://${req.headers.host || "localhost"}`);

    if (urlObj.pathname === "/internal/ws") {
      if (urlObj.searchParams.get("secret") !== INTERNAL_SECRET) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        return socket.destroy();
      }
      const ws = upgradeToWs(req, socket);
      if (!ws) return;
      if (state.workerWs && !state.workerWs.closed) state.workerWs.close();
      state.workerWs = ws;
      addLog({ actor: "system", action: "worker", detail: "ego-lite worker connected" });

      ws.onMessage = (buf, isBin) => {
        if (isBin) {
          broadcastFrame(buf);
        } else {
          try {
            const msg = JSON.parse(buf.toString("utf8"));
            if (msg.type === "meta") {
              state.spaces = msg.spaces || [];
              const alive = new Set(state.spaces.map((s) => s.spaceId));
              for (const sid of state.handoffs.keys()) {
                if (!alive.has(sid)) state.handoffs.delete(sid);
              }
              broadcastMeta();
            } else if (msg.type === "rpc_res" && msg.reqId) {
              const entry = pendingRpc.get(msg.reqId);
              if (entry) {
                clearTimeout(entry.timer);
                pendingRpc.delete(msg.reqId);
                if (msg.ok) entry.resolve(msg.data);
                else entry.reject(new Error(msg.error || "Worker error"));
              }
            }
          } catch {}
        }
      };
      ws.onClose = () => {
        if (state.workerWs === ws) {
          state.workerWs = null;
          broadcastMeta();
        }
      };
      syncWorkerConfig();
      return;
    }

    if (urlObj.pathname === "/ws") {
      if (!isAuthorized(req, urlObj)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        return socket.destroy();
      }
      const ws = upgradeToWs(req, socket);
      if (!ws) return;
      ws.focusSpaceId = null;
      browserClients.add(ws);

      ws.sendText({
        type: "meta",
        spaces: enrichedSpaces(),
        fps: state.fps,
        workerConnected: Boolean(state.workerWs && !state.workerWs.closed),
      });
      for (const frameBuf of state.lastFrames.values()) {
        ws.sendBinary(frameBuf);
      }

      ws.onMessage = (buf, isBin) => {
        if (isBin) return;
        try {
          const msg = JSON.parse(buf.toString("utf8"));
          if (msg.type === "focus") {
            ws.focusSpaceId = msg.spaceId ? Number(msg.spaceId) : null;
            syncWorkerConfig();
          } else if (msg.type === "resume" && msg.spaceId) {
            resolveHandoff(msg.spaceId, "human");
          } else if (msg.type === "cmd" && state.workerWs && !state.workerWs.closed) {
            const p = msg.payload || {};
            if (["click", "goto", "demo", "close", "type", "newTab", "selectTab", "closeTab", "back", "forward", "reload"].includes(p.type)) {
              const detail = p.url || p.text || p.label || (p.x != null ? `(${p.x}, ${p.y})` : p.name || "");
              addLog({ actor: "human", spaceId: p.spaceId ?? null, action: p.type, detail: String(detail).slice(0, 50) });
            }
            state.workerWs.sendText(msg);
          }
        } catch {}
      };

      ws.onClose = () => {
        browserClients.delete(ws);
        syncWorkerConfig();
      };

      syncWorkerConfig();
      return;
    }

    socket.destroy();
  });

  return new Promise((resolve) => {
    server.listen(PORT, HOST, () => {
      const accessUrl = NO_AUTH ? BASE_URL : `${BASE_URL}/?token=${TOKEN}`;
      console.log(`ego-wall listening on http://${HOST}:${PORT}`);
      console.log(`Access URL: ${accessUrl}`);
      startWorker();
      resolve({ port: PORT, host: HOST, baseUrl: BASE_URL, token: TOKEN, accessUrl });
    });
  });
}

// Allow direct `node server.mjs` execution
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer();
}
