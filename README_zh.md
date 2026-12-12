# ego-wall

**面向 [`ego(lite)`](https://github.com/citrolabs/ego-lite) 的自托管、零依赖 AI 浏览器屏幕墙、REST API、MCP Server 与人工接管（HITL）控制台。**

[English](./README.md)

---

## 核心特性

- **超低延迟多路屏幕墙**：全双工裸二进制 WebSocket（`Worker ⇄ 服务端 ⇄ 浏览器 <canvas>`）+ `createImageBitmap` 零堆积渲染，单屏实测 **18～25 FPS**，无 HTTP 轮询与 Base64 抖动。
- **每张卡片原生多标签**：直接在屏幕墙卡片或聚焦视图中切换标签页、点 `+` 新建、点 `×` 关闭，自动纳管页面内 `target="_blank"` 新开标签。
- **毫秒级远程接管**：点击、滚轮、键盘输入与快捷键（`Cmd/Ctrl + C/V/A`）直走原始 CDP（`Input.dispatchMouseEvent` / `Input.insertText`），支持前进/后退/刷新与一键截图。
- **人工接管闭环（Human-in-the-Loop）**：AI 遇到扫码登录、2FA、支付确认或验证码时调用 `POST /api/v1/spaces/:id/handoff`（或 MCP 工具 `ego_handoff_to_human`），屏幕墙对应卡片立即高亮并弹桌面通知；人工操作完点击「交回给 AI」，AI 自动恢复执行。
- **AI 原生即插即用**：内置 **REST API v1**、**OpenAPI 3.1**（`/api/v1/openapi.json`）、**零依赖 stdio MCP Server**（`ego-wall mcp`）以及 Agent **`SKILL.md`**。
- **零外部依赖**：纯 Node.js（`>=22`），无 `npm install`，极简浅色/深色双主题，自带沉浸式全屏墙（按 `F`）。

---

## 系统架构

```mermaid
flowchart LR
  AI["AI Agent / MCP 客户端 / 自动化脚本"] -->|REST API v1 / MCP| S["ego-wall 服务端 (Node.js)"]
  U["人类浏览器 (屏幕墙控制台)"] <-->|二进制 WS + 远程控制| S
  S <-->|全双工二进制 WS| W["常驻 ego-browser Worker"]
  W <-->|本地 IPC / CDP| E["ego(lite) 桌面浏览器"]
```

---

## 快速开始

### 环境要求
- 已安装并运行 [ego(lite)](https://github.com/citrolabs/ego-lite)（终端可执行 `ego-browser skill`）
- Node.js `>= 22`

### 本地启动

```bash
git clone https://github.com/Jovesong1/ego-wall.git
cd ego-wall
node ./bin/ego-wall.mjs --open
```

首次启动会自动生成 `.token` 并在终端打印带鉴权的访问链接：

```text
ego-wall listening on http://127.0.0.1:8787
Access URL: http://127.0.0.1:8787/?token=<YOUR_TOKEN>
```

### 常用启动参数

```bash
# 本机自用免鉴权
node ./bin/ego-wall.mjs --no-auth --open

# 局域网访问（自动开启 Token 鉴权 + 登录页）
node ./bin/ego-wall.mjs --host 0.0.0.0 --public-host 192.168.1.10 --port 8787

# Linux 服务器通过 SSH 桥接远程 Mac 上的 ego(lite)
node ./bin/ego-wall.mjs --host 0.0.0.0 --public-host <LINUX_IP> --ego-bin /usr/local/bin/ego-browser
```

---

## 接入 AI（MCP Server）

在 **Claude Desktop / Cursor / Antigravity / Windsurf** 中加入以下 MCP 配置即可让 AI 直接操控浏览器：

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
