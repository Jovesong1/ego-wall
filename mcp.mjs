// Zero-dependency stdio MCP Server (JSON-RPC 2.0) for ego-wall.
// Connects Claude Desktop, Cursor, Antigravity, Windsurf, or any MCP client
// directly to ego-wall's REST API v1 + Human-in-the-Loop Screen Wall.

import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = (process.env.EGO_WALL_URL || "http://127.0.0.1:8787").replace(/\/+$/, "");

let TOKEN = process.env.EGO_WALL_TOKEN || "";
if (!TOKEN) {
  const tokenFile = path.join(__dirname, ".token");
  if (fs.existsSync(tokenFile)) {
    TOKEN = fs.readFileSync(tokenFile, "utf8").trim();
  }
}

async function api(method, apiPath, body) {
  const headers = { "Content-Type": "application/json" };
  if (TOKEN) headers["Authorization"] = `Bearer ${TOKEN}`;
  const res = await fetch(`${BASE_URL}${apiPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = { ok: res.ok, raw: text };
  }
  if (!res.ok || json.ok === false) {
    throw new Error(json.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return json;
}

const TOOLS = [
  {
    name: "ego_list_spaces",
    description: "List all active AI browser TaskSpaces on the ego-wall, including tabs, URLs, titles, and handoff state.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "ego_create_space",
    description: "Create a new isolated AI browser TaskSpace in ego(lite) and optionally open a URL. It immediately appears live on the Screen Wall.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Short descriptive name for the task space" },
        url: { type: "string", description: "Initial URL to navigate to" },
      },
    },
  },
  {
    name: "ego_close_space",
    description: "Close and clean up an AI browser TaskSpace when the task is complete.",
    inputSchema: {
      type: "object",
      required: ["spaceId"],
      properties: { spaceId: { type: "integer", description: "TaskSpace ID" } },
    },
  },
  {
    name: "ego_navigate",
    description: "Navigate a tab inside a TaskSpace to a URL.",
    inputSchema: {
      type: "object",
      required: ["spaceId", "url"],
      properties: {
        spaceId: { type: "integer" },
        url: { type: "string" },
        label: { type: "string", description: "Optional tab label (e.g. p1, p2)" },
      },
    },
  },
  {
    name: "ego_snapshot",
    description: "Get the semantic accessibility DOM snapshot (with interactive @ref markers) of a page. Preferred over screenshots for locating elements.",
    inputSchema: {
      type: "object",
      required: ["spaceId"],
      properties: {
        spaceId: { type: "integer" },
        label: { type: "string" },
        scope: { type: "string", enum: ["only_within_viewport", "full_page", "subtree"] },
      },
    },
  },
  {
    name: "ego_screenshot",
    description: "Capture a visual screenshot of a page inside a TaskSpace.",
    inputSchema: {
      type: "object",
      required: ["spaceId"],
      properties: {
        spaceId: { type: "integer" },
        label: { type: "string" },
        quality: { type: "integer", minimum: 30, maximum: 95 },
      },
    },
  },
  {
    name: "ego_act",
    description: "Perform an action on a page: click, fill, type, press, wheel, eval, waitForSelector, back, forward, reload.",
    inputSchema: {
      type: "object",
      required: ["spaceId", "action"],
      properties: {
        spaceId: { type: "integer" },
        label: { type: "string" },
        action: {
          type: "string",
          enum: ["click", "fill", "type", "press", "wheel", "eval", "waitForSelector", "back", "forward", "reload"],
        },
        selector: { type: "string", description: "Snapshot ref (e.g. @12), text=..., or CSS selector" },
        value: { type: "string", description: "Value for fill" },
        text: { type: "string", description: "Text for type" },
        key: { type: "string", description: "Key name for press (e.g. Enter, Tab, Escape)" },
        x: { type: "number" },
        y: { type: "number" },
        dx: { type: "number" },
        dy: { type: "number" },
        expression: { type: "string", description: "JS expression for eval" },
      },
    },
  },
  {
    name: "ego_handoff_to_human",
    description: "Pause and ask the human user to take over on the ego-wall Screen Wall (e.g. for login, QR code, 2FA, CAPTCHA, or payment). Blocks until the user clicks Resume AI.",
    inputSchema: {
      type: "object",
      required: ["spaceId", "reason"],
      properties: {
        spaceId: { type: "integer" },
        reason: { type: "string", description: "Clear instruction shown to the user on the Screen Wall" },
        timeoutMs: { type: "integer", description: "Max wait time in ms (default 180000)" },
      },
    },
  },
];

async function executeTool(name, args = {}) {
  switch (name) {
    case "ego_list_spaces": {
      const data = await api("GET", "/api/v1/spaces");
      return [{ type: "text", text: JSON.stringify(data.spaces, null, 2) }];
    }
    case "ego_create_space": {
      const data = await api("POST", "/api/v1/spaces", { name: args.name, url: args.url });
      return [{ type: "text", text: JSON.stringify(data, null, 2) }];
    }
    case "ego_close_space": {
      const data = await api("DELETE", `/api/v1/spaces/${args.spaceId}`);
      return [{ type: "text", text: JSON.stringify(data) }];
    }
    case "ego_navigate": {
      const data = await api("POST", `/api/v1/spaces/${args.spaceId}/navigate`, {
        url: args.url,
        label: args.label,
      });
      return [{ type: "text", text: JSON.stringify(data) }];
    }
    case "ego_snapshot": {
      const data = await api("POST", `/api/v1/spaces/${args.spaceId}/snapshot`, {
        label: args.label,
        scope: args.scope,
      });
      return [{ type: "text", text: `Title: ${data.title}\nURL: ${data.url}\n\n${data.snapshot}` }];
    }
    case "ego_screenshot": {
      const data = await api("POST", `/api/v1/spaces/${args.spaceId}/screenshot`, {
        label: args.label,
        format: "jpeg",
        quality: args.quality || 80,
      });
      return [
        { type: "text", text: `Title: ${data.title}\nURL: ${data.url}` },
        { type: "image", data: data.base64, mimeType: "image/jpeg" },
      ];
    }
    case "ego_act": {
      const { spaceId, ...rest } = args;
      const data = await api("POST", `/api/v1/spaces/${spaceId}/act`, rest);
      return [{ type: "text", text: JSON.stringify(data) }];
    }
    case "ego_handoff_to_human": {
      const data = await api("POST", `/api/v1/spaces/${args.spaceId}/handoff`, {
        reason: args.reason,
        wait: true,
        timeoutMs: args.timeoutMs || 180000,
      });
      return [{ type: "text", text: JSON.stringify(data) }];
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n");
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", async (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let req;
  try {
    req = JSON.parse(trimmed);
  } catch {
    return;
  }

  const { id, method, params } = req;
  if (method === "notifications/initialized" || id === undefined) return;

  try {
    if (method === "initialize") {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "ego-wall", version: "1.0.0" },
        },
      });
    }
    if (method === "tools/list") {
      return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
    }
    if (method === "tools/call") {
      const content = await executeTool(params?.name, params?.arguments || {});
      return send({ jsonrpc: "2.0", id, result: { content } });
    }
    return send({
      jsonrpc: "2.0",
      id,
      error: { code: -32601, message: `Method not found: ${method}` },
    });
  } catch (err) {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [{ type: "text", text: String(err?.message || err) }],
      },
    });
  }
});
