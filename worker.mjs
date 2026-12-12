// Persistent ego-browser nodejs worker script.
// Streams binary JPEG frames over full-duplex WebSocket, executes AI RPC calls,
// and handles sub-10ms raw CDP input for human remote takeover.

export function buildWorkerScript({ wsUrl }) {
  return `
const WS_URL = ${JSON.stringify(wsUrl)};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let ws = null;
let wsOpen = false;
let active = false;
let subscribedIds = null; // null = all spaces, Set<number> = union of focused spaces
let highQualityIds = new Set();
let needMetaRefresh = true;

// Cached handles: spaceId -> { space, task, tabs, activeLabel, page, viewport }
const cache = new Map();
// Per-space selected tab: spaceId -> label
const selectedTabs = new Map();
let cachedMetaList = [];

function sendJson(obj) {
  if (wsOpen && ws) ws.send(JSON.stringify(obj));
}

function connectWs() {
  return new Promise((resolve) => {
    const s = new WebSocket(WS_URL);
    s.binaryType = "arraybuffer";
    s.onopen = () => {
      ws = s;
      wsOpen = true;
      resolve(true);
    };
    s.onerror = () => resolve(false);
    s.onclose = () => {
      if (ws === s) {
        ws = null;
        wsOpen = false;
      }
    };
    s.onmessage = (ev) => {
      try {
        const msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
        if (msg.type === "config") {
          active = Boolean(msg.active);
          subscribedIds = Array.isArray(msg.subscribedIds) ? new Set(msg.subscribedIds) : null;
          highQualityIds = new Set(Array.isArray(msg.highQualityIds) ? msg.highQualityIds : []);
        } else if (msg.type === "cmd") {
          handleCmd(msg.payload, msg.reqId || null);
        }
      } catch {}
    };
  });
}

async function resolvePage(spaceId, label) {
  const sid = Number(spaceId);
  let entry = cache.get(sid);
  if (!entry) {
    const task = await taskSpace(sid);
    const tabs = await task.tabs();
    const labeled = tabs.filter((t) => t.label);
    const wanted = label || selectedTabs.get(sid) || "";
    const tab = (wanted && labeled.find((t) => t.label === wanted))
      || labeled.find((t) => t.active)
      || labeled[0];
    if (!tab) throw new Error("No labeled tab in space " + sid);
    const page = task.page(tab.label);
    entry = { task, tabs: labeled, activeLabel: tab.label, page, viewport: { w: 1280, h: 800 } };
    cache.set(sid, entry);
  }
  if (label && label !== entry.activeLabel) {
    return { task: entry.task, page: entry.task.page(label) };
  }
  return { task: entry.task, page: entry.page };
}

async function handleCmd(p, reqId) {
  if (!p) return;
  const reply = (ok, data, error) => {
    if (reqId) sendJson({ type: "rpc_res", reqId, ok, data, error });
  };
  try {
    const type = p.type;

    if (type === "click") {
      const { page } = await resolvePage(p.spaceId, p.label);
      if (p.selector) {
        await page.click(String(p.selector));
      } else {
        const x = Number(p.x), y = Number(p.y);
        await page.cdp("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "none", clickCount: 0 });
        await page.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await page.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
      }
      return reply(true, { ok: true });
    }

    if (type === "wheel") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.cdp("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: Number(p.x || 400),
        y: Number(p.y || 300),
        deltaX: Number(p.dx || 0),
        deltaY: Number(p.dy || 0),
      });
      return reply(true, { ok: true });
    }

    if (type === "type") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.cdp("Input.insertText", { text: String(p.text || "") });
      return reply(true, { ok: true });
    }

    if (type === "key" || type === "press") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.keyboard.press(String(p.key || ""));
      return reply(true, { ok: true });
    }

    if (type === "back") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.evaluate(() => history.back());
      needMetaRefresh = true;
      return reply(true, { ok: true });
    }

    if (type === "forward") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.evaluate(() => history.forward());
      needMetaRefresh = true;
      return reply(true, { ok: true });
    }

    if (type === "reload") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.cdp("Page.reload", {});
      needMetaRefresh = true;
      return reply(true, { ok: true });
    }

    if (type === "fill") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.fill(String(p.selector), String(p.value ?? ""));
      return reply(true, { ok: true });
    }

    if (type === "waitForSelector") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.waitForSelector(String(p.selector), {
        state: p.state || "visible",
        timeout: Number(p.timeout || 10000),
      });
      return reply(true, { ok: true });
    }

    if (type === "eval") {
      const { page } = await resolvePage(p.spaceId, p.label);
      const result = await page.evaluate(String(p.expression || "document.title"));
      return reply(true, { result });
    }

    if (type === "snapshot") {
      const { page } = await resolvePage(p.spaceId, p.label);
      const scope = p.scope === "viewport" ? "only_within_viewport" : p.scope;
      const opts = scope ? { scope, ...(p.root ? { root: p.root } : {}) } : undefined;
      const snapshot = await page.snapshot(opts);
      const [title, url] = await Promise.all([page.title(), page.url()]);
      return reply(true, { title, url, snapshot });
    }

    if (type === "screenshot") {
      const { page } = await resolvePage(p.spaceId, p.label);
      const format = p.format === "png" ? "png" : "jpeg";
      const params = { format };
      if (format === "jpeg") params.quality = Math.min(95, Math.max(30, Number(p.quality || 82)));
      const shot = await page.cdp("Page.captureScreenshot", params);
      const [title, url] = await Promise.all([page.title(), page.url()]);
      return reply(true, { format, title, url, base64: shot.data });
    }

    if (type === "goto" || type === "navigate") {
      const { page } = await resolvePage(p.spaceId, p.label);
      await page.goto(String(p.url || ""), { timeout: Number(p.timeout || 25000) });
      needMetaRefresh = true;
      const [title, url] = await Promise.all([page.title(), page.url()]);
      return reply(true, { title, url });
    }

    if (type === "demo" || type === "createSpace") {
      const name = String(p.name || "agent-" + Date.now());
      const task = await taskSpace(name);
      const page = task.page("p1");
      selectedTabs.set(task.spaceId, "p1");
      if (p.url) {
        await page.goto(String(p.url), { timeout: Number(p.timeout || 25000) });
      }
      needMetaRefresh = true;
      const [title, url] = await Promise.all([page.title(), page.url()]);
      return reply(true, { spaceId: task.spaceId, name, label: "p1", title, url });
    }

    if (type === "newTab") {
      const { task } = await resolvePage(p.spaceId, p.label);
      const page = await task.newPage();
      selectedTabs.set(Number(p.spaceId), page.label);
      await page.cdp("Page.bringToFront").catch(() => {});
      if (p.url) {
        await page.goto(String(p.url), { timeout: Number(p.timeout || 25000) });
      }
      needMetaRefresh = true;
      const [title, url] = await Promise.all([page.title(), page.url()]);
      return reply(true, { spaceId: Number(p.spaceId), label: page.label, title, url });
    }

    if (type === "selectTab") {
      const sid = Number(p.spaceId);
      const label = String(p.label || "");
      if (label) {
        selectedTabs.set(sid, label);
        const { page } = await resolvePage(sid, label);
        await page.cdp("Page.bringToFront").catch(() => {});
        const entry = cache.get(sid);
        if (entry) {
          entry.activeLabel = label;
          entry.page = page;
        }
        needMetaRefresh = true;
      }
      return reply(true, { spaceId: sid, label });
    }

    if (type === "closeTab") {
      const sid = Number(p.spaceId);
      const label = String(p.label || "");
      const { page } = await resolvePage(sid, label);
      await page.close();
      if (selectedTabs.get(sid) === label) selectedTabs.delete(sid);
      needMetaRefresh = true;
      return reply(true, { spaceId: sid, closedLabel: label });
    }

    if (type === "close" || type === "closeSpace") {
      const sid = Number(p.spaceId);
      const entry = cache.get(sid);
      const task = entry?.task || (await taskSpace(sid));
      cache.delete(sid);
      selectedTabs.delete(sid);
      await task.finish({ keep: [] });
      needMetaRefresh = true;
      return reply(true, { closed: sid });
    }

    return reply(false, null, "Unsupported command: " + type);
  } catch (err) {
    needMetaRefresh = true;
    return reply(false, null, String(err?.message || err));
  }
}

async function refreshMetadata() {
  const spaces = await listTaskSpaces();
  const agentSpaces = spaces.filter((s) => s.ownership === "agent");
  const aliveIds = new Set(agentSpaces.map((s) => s.id));

  for (const id of cache.keys()) {
    if (!aliveIds.has(id)) {
      cache.delete(id);
      selectedTabs.delete(id);
    }
  }

  const nextMeta = [];
  await Promise.all(agentSpaces.map(async (s) => {
    try {
      const prev = cache.get(s.id);
      const task = prev?.task || (await taskSpace(s.id));
      let tabs = await task.tabs();
      let adopted = false;
      for (const t of tabs) {
        if (!t.label && t.page) {
          try {
            const p = await task.adopt(t.page);
            selectedTabs.set(s.id, p.label);
            adopted = true;
          } catch {}
        }
      }
      if (adopted) tabs = await task.tabs();
      const labeled = tabs.filter((t) => t.label);
      const wanted = selectedTabs.get(s.id) || "";
      const tab = (wanted && labeled.find((t) => t.label === wanted))
        || labeled.find((t) => t.active)
        || labeled[0];

      if (!tab) return;
      selectedTabs.set(s.id, tab.label);
      const page = task.page(tab.label);
      let viewport = prev?.viewport;
      if (!viewport || prev?.activeLabel !== tab.label) {
        viewport = await page.evaluate(() => ({
          w: window.innerWidth || 1280,
          h: window.innerHeight || 800,
        })).catch(() => ({ w: 1280, h: 800 }));
      }
      cache.set(s.id, { space: s, task, tabs: labeled, activeLabel: tab.label, page, viewport });
      nextMeta.push({
        spaceId: s.id,
        name: s.name,
        label: tab.label,
        title: tab.title,
        url: tab.url,
        viewport,
        tabs: labeled.map((t) => ({ label: t.label, title: t.title, url: t.url, active: t.active })),
      });
    } catch {
      cache.delete(s.id);
    }
  }));

  nextMeta.sort((a, b) => a.spaceId - b.spaceId);
  cachedMetaList = nextMeta;
  sendJson({ type: "meta", spaces: cachedMetaList });
}

function sendFrameBinary(spaceId, base64Jpeg) {
  if (!wsOpen || !ws || ws.bufferedAmount > 512 * 1024) return;
  const jpg = Buffer.from(base64Jpeg, "base64");
  const packet = Buffer.allocUnsafe(4 + jpg.length);
  packet.writeUInt32BE(spaceId, 0);
  jpg.copy(packet, 4);
  ws.send(packet);
}

let lastMetaAt = 0;

while (true) {
  if (!wsOpen) {
    const ok = await connectWs();
    if (!ok) {
      await sleep(500);
      continue;
    }
    needMetaRefresh = true;
  }

  try {
    const now = Date.now();
    if (needMetaRefresh || now - lastMetaAt > (active ? 1800 : 2500)) {
      needMetaRefresh = false;
      lastMetaAt = now;
      await refreshMetadata();
    }

    if (!active || cache.size === 0) {
      await sleep(250);
      continue;
    }

    const targets = subscribedIds
      ? [...cache.entries()].filter(([sid]) => subscribedIds.has(sid))
      : [...cache.entries()];

    await Promise.all(targets.map(async ([sid, entry]) => {
      try {
        const quality = highQualityIds.has(sid) ? 74 : 52;
        const shot = await entry.page.cdp("Page.captureScreenshot", {
          format: "jpeg",
          quality,
          optimizeForSpeed: true,
        });
        if (shot && shot.data) {
          sendFrameBinary(sid, shot.data);
        }
      } catch {
        needMetaRefresh = true;
      }
    }));

    await sleep(4);
  } catch {
    needMetaRefresh = true;
    await sleep(200);
  }
}
`;
}
