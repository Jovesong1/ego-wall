---
name: ego-wall
description: >-
  Control real logged-in Chromium browser spaces via the ego-wall REST API or MCP server,
  with live multi-screen wall streaming and Human-in-the-Loop (HITL) escalation for logins,
  2FA, or CAPTCHAs.
---

# ego-wall Skill

Use `ego-wall` when you want to automate web tasks inside `ego(lite)` while letting the user
watch in real time on the Screen Wall and take over seamlessly when manual input is required.

## Configuration

Set two environment variables (or read from the ego-wall UI's **API** tab):

- `EGO_WALL_URL` (default: `http://127.0.0.1:8787`)
- `EGO_WALL_TOKEN` (Bearer token)

## Workflow

1. **Create a Space**:
   ```bash
   curl -s -X POST "$EGO_WALL_URL/api/v1/spaces" \
     -H "Authorization: Bearer $EGO_WALL_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"name":"task","url":"https://example.com"}'
   ```
2. **Observe via DOM Snapshot** (preferred over raw screenshots for clicking/filling):
   ```bash
   curl -s -X POST "$EGO_WALL_URL/api/v1/spaces/$SPACE_ID/snapshot" \
     -H "Authorization: Bearer $EGO_WALL_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"scope":"only_within_viewport"}'
   ```
3. **Act** (`click`, `fill`, `type`, `press`, `wheel`, `eval`, `waitForSelector`, `back`, `forward`, `reload`):
   ```bash
   curl -s -X POST "$EGO_WALL_URL/api/v1/spaces/$SPACE_ID/act" \
     -H "Authorization: Bearer $EGO_WALL_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"action":"click","selector":"@12"}'
   ```
4. **Human-in-the-Loop Escalation** (when login, 2FA, payment, or CAPTCHA is needed):
   ```bash
   curl -s -X POST "$EGO_WALL_URL/api/v1/spaces/$SPACE_ID/handoff" \
     -H "Authorization: Bearer $EGO_WALL_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"reason":"Please complete login / verification","wait":true,"timeoutMs":180000}'
   ```
   The card highlights on the user's Screen Wall. Once the user finishes and clicks
   **Resume AI**, the request returns `{"ok":true,"resumed":true}` and you can continue.
5. **Cleanup**:
   ```bash
   curl -s -X DELETE "$EGO_WALL_URL/api/v1/spaces/$SPACE_ID" \
     -H "Authorization: Bearer $EGO_WALL_TOKEN"
   ```
