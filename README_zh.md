# ego-wall

**让 Linux 服务器 / Linux 下的 AI Agent 远程调用其他电脑（macOS / Windows）上的 [`ego(lite)`](https://github.com/citrolabs/ego-lite) 浏览器——自带低延迟多路屏幕墙、REST API、MCP Server 与人工接管（HITL）控制台。**

[English](./README.md)

---

## 效果预览

### 多路实时屏幕墙（支持每卡片多标签切换）
![ego-wall 多路屏幕墙](./docs/screenshots/ego-wall-1-wall.png)

### 聚焦模式 + AI 人工接管（HITL）提醒 + 实时活动流
![ego-wall 聚焦与人工接管](./docs/screenshots/ego-wall-2-focus.png)

### 内置 AI 控制平面（REST API v1 & MCP 接入页）
![ego-wall API 控制台](./docs/screenshots/ego-wall-3-api.png)

---

## 为什么做 `ego-wall`？

[`ego(lite)`](https://github.com/citrolabs/ego-lite) 是一款专为 AI Agent 打造的浏览器，能让 AI 在隔离的 **TaskSpace** 中直接复用你真实的登录态（Cookie、会话、插件）。但在实际使用中存在一个核心痛点：

1. **`ego(lite)` 目前是 macOS / Windows 桌面端程序**，且出于安全设计仅通过本机 IPC 通信，不开放远程调试端口；
2. **大量 AI 编程助手与自动化服务跑在 Linux 上**（Debian/Ubuntu 开发机、家庭实验室、VPS、Docker 容器），无法直接本地运行 `ego(lite)`。

**`ego-wall` 通过 SSH 透明桥接 + 局域网/组网二进制 WebSocket，让你的 Linux 主机和 Linux AI Agent 可以直接、低延迟地操控另一台 Mac 或 Windows 电脑上的 `ego(lite)`**，同时提供一个极简 Web 屏幕墙，让你在任意设备的浏览器里实时围观多路 AI 画面，遇到登录/验证码时随时接管再交回给 AI。

> 当然，如果你在 Mac / Windows 本机运行，也完全支持单机本地直连模式。

---

## 系统架构（Linux 主机 ⇄ 远程 Mac / Windows `ego(lite)`）

```mermaid
flowchart LR
  subgraph Linux["Linux 主机 / AI Agent 服务器"]
    AI["AI Agent（Antigravity / Claude Code / Codex / MCP / 脚本）"]
    S["ego-wall 服务端（纯 Node.js · 零依赖）"]
    SSH["SSH 转发脚本（/usr/local/bin/ego-browser）"]
    AI -->|"REST API v1 / MCP"| S
    S -->|"通过 SSH 拉起常驻 Worker"| SSH
  end

  subgraph Desktop["另一台电脑（macOS / Windows）"]
    W["常驻 ego-browser Worker"]
    E["ego(lite) 桌面浏览器（真实登录态）"]
    SSH -.->|"SSH ControlMaster 免密通道"| W
    W <-->|"全双工二进制 WS（局域网 / Tailscale）"| S
    W <-->|"本地 IPC / CDP"| E
  end

  U["任意浏览器（实时屏幕墙控制台）"] <-->|"二进制 WS + 远程接管"| S
```

---

## 核心特性

- **Linux 远程调用 Mac / Windows 上的 `ego(lite)`**：Linux 上的 AI Agent 无缝复用另一台桌面电脑的真实浏览器登录态，无需在桌面端暴露不安全的 Chromium 调试端口。
- **超低延迟多路屏幕墙**：全双工裸二进制 WebSocket + `<canvas>`（`createImageBitmap`）零堆积渲染，单屏实测 **18～25 FPS**，无 HTTP 轮询与 Base64 抖动。
- **每张卡片原生多标签**：直接在屏幕墙卡片或聚焦视图中切换标签页、点 `+` 新建、点 `×` 关闭，自动纳管页面内 `target="_blank"` 新开标签。
- **毫秒级远程接管**：点击、滚轮、键盘输入、浏览器后退/前进/刷新与快捷键（`Cmd/Ctrl + C/V/A`）直走原始 CDP（`Input.dispatchMouseEvent` / `Input.insertText`）。
- **人工接管闭环（Human-in-the-Loop）**：Linux 上的 AI 遇到扫码登录、2FA、支付确认或验证码时调用 `POST /api/v1/spaces/:id/handoff`（或 MCP 工具 `ego_handoff_to_human`），屏幕墙对应卡片立即高亮并弹桌面通知；人工操作完点击「交回给 AI」，AI 自动恢复执行。
- **AI 原生即插即用**：内置 **REST API v1**、**OpenAPI 3.1**（`/api/v1/openapi.json`）、**零依赖 stdio MCP Server**（`ego-wall mcp`）以及 Agent **`SKILL.md`**。
- **零外部依赖**：纯 Node.js（`>=22`），无需 `npm install`，支持浅色/深色双主题与沉浸式全屏墙（按 `F`）。

---

## 快速开始：在 Linux 上远程调用 Mac / Windows 的 `ego(lite)`

### 第一步：准备运行 `ego(lite)` 的 Mac 或 Windows 电脑
1. 安装并启动 [ego(lite)](https://github.com/citrolabs/ego-lite)，在终端确认 `ego-browser skill` 正常输出；
2. 开启 SSH（macOS：`系统设置 → 通用 → 共享 → 远程登录`；Windows：开启 `OpenSSH Server`），并配置好从 Linux 到该电脑的免密 SSH 登录。

### 第二步：在 Linux 上创建 SSH 透明转发脚本（`/usr/local/bin/ego-browser`）

```bash
cat <<'EOF' | sudo tee /usr/local/bin/ego-browser >/dev/null
#!/usr/bin/env bash
set -euo pipefail

SSH_KEY="${EGO_SSH_KEY:-$HOME/.ssh/id_ed25519}"
SSH_HOST="${EGO_SSH_HOST:-user@<Mac或Windows的IP>}"
REMOTE_BIN="${EGO_REMOTE_BIN:-/Users/<用户名>/.local/bin/ego-browser}"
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

# 验证 Linux 已经可以直接调用远程电脑上的 ego(lite)
ego-browser skill | tail -n 3
```

### 第三步：在 Linux 上启动 `ego-wall`

```bash
git clone https://github.com/Jovesong1/ego-wall.git
cd ego-wall
node ./bin/ego-wall.mjs --host 0.0.0.0 --public-host <Linux的局域网或Tailscale_IP> --port 8787
```

> 注意：`--public-host` 填你的 Mac / Windows 能够访问到的 Linux IP（局域网 IP 或 Tailscale IP），用于远程 `ego-browser` Worker 直接通过二进制 WebSocket 向 Linux 回传实时画面。

首次启动会自动生成 `.token` 并在终端打印带鉴权的访问链接：

```text
ego-wall listening on http://0.0.0.0:8787
Access URL: http://<Linux_IP>:8787/?token=<YOUR_TOKEN>
```

### 单机本地模式（直接在 Mac / Windows 上运行）

如果直接在装有 `ego(lite)` 的电脑本机启动：

```bash
node ./bin/ego-wall.mjs --open
# 本机自用免鉴权：
node ./bin/ego-wall.mjs --no-auth --open
```

---

## 接入 AI（MCP Server）

在 Linux（或任意机器）上的 **Claude Desktop / Cursor / Antigravity / Windsurf** 中加入以下 MCP 配置即可让 AI 直接操控远程 `ego(lite)`：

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

内置 MCP 工具：`ego_list_spaces`、`ego_create_space`、`ego_close_space`、`ego_navigate`、`ego_snapshot`、`ego_screenshot`、`ego_act`、`ego_handoff_to_human`。

---

## REST API v1

所有接口使用 `Authorization: Bearer <TOKEN>` 鉴权，完整 OpenAPI 3.1 文档位于 `GET /api/v1/openapi.json`。

| 方法 | 路径 | 说明 |
| :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Worker 状态、活跃画面数、实时帧率与运行时长 |
| `GET` | `/api/v1/spaces` | 列出所有 TaskSpace、多标签与人工接管状态 |
| `POST` | `/api/v1/spaces` | 新建 AI 浏览器画面（`{ name, url }`） |
| `DELETE` | `/api/v1/spaces/:id` | 关闭并清理指定 TaskSpace |
| `POST` | `/api/v1/spaces/:id/tabs` | 新建标签页（`{ url }`） |
| `POST` | `/api/v1/spaces/:id/navigate` | 页面跳转（`{ url, label? }`） |
| `POST` | `/api/v1/spaces/:id/snapshot` | 获取语义 DOM 快照（`{ scope?, label? }`） |
| `POST` | `/api/v1/spaces/:id/screenshot` | 获取 Base64 截图 |
| `POST` | `/api/v1/spaces/:id/act` | 执行动作：`click` / `fill` / `type` / `press` / `wheel` / `eval` / `waitForSelector` / `back` / `forward` / `reload` |
| `POST` | `/api/v1/spaces/:id/handoff` | 触发人工接管（`{ reason, wait: true }`） |
| `POST` | `/api/v1/spaces/:id/resume` | 交回给 AI 继续执行 |
| `GET` | `/api/v1/logs` | 获取实时 AI 与人工操作日志 |

---

## 开源协议

[MIT](./LICENSE)
