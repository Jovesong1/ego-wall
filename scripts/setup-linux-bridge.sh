#!/usr/bin/env bash
set -euo pipefail

# One-step setup script for Linux hosts to remotely call ego(lite) on macOS/Windows over SSH.
# Usage:
#   ./scripts/setup-linux-bridge.sh --ssh user@192.168.1.50 [--key ~/.ssh/id_ed25519] [--remote-bin /Users/user/.local/bin/ego-browser] [--dest /usr/local/bin/ego-browser]

SSH_HOST=""
SSH_KEY="$HOME/.ssh/id_ed25519"
REMOTE_BIN=""
DEST="/usr/local/bin/ego-browser"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --ssh)        SSH_HOST="$2"; shift 2 ;;
    --key)        SSH_KEY="$2"; shift 2 ;;
    --remote-bin) REMOTE_BIN="$2"; shift 2 ;;
    --dest)       DEST="$2"; shift 2 ;;
    -h|--help)
      echo "Usage: $0 --ssh <user@host> [--key <ssh_key>] [--remote-bin <path>] [--dest /usr/local/bin/ego-browser]"
      exit 0
      ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

if [[ -z "$SSH_HOST" ]]; then
  echo "Error: --ssh <user@host> is required." >&2
  exit 1
fi

SSH_OPTS=(-i "$SSH_KEY" -o BatchMode=yes -o ConnectTimeout=10)

echo "[1/3] Testing passwordless SSH to $SSH_HOST ..."
ssh "${SSH_OPTS[@]}" "$SSH_HOST" true

if [[ -z "$REMOTE_BIN" ]]; then
  echo "[2/3] Auto-detecting remote ego-browser binary ..."
  REMOTE_BIN=$(ssh "${SSH_OPTS[@]}" "$SSH_HOST" 'export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; command -v ego-browser' 2>/dev/null || true)
  if [[ -z "$REMOTE_BIN" ]]; then
    echo "Error: Could not find ego-browser on $SSH_HOST. Install ego(lite) first or pass --remote-bin." >&2
    exit 1
  fi
fi
echo "      Found: $REMOTE_BIN"

echo "[3/3] Installing SSH wrapper at $DEST ..."
WRAPPER_CONTENT=$(cat <<EOF
#!/usr/bin/env bash
set -euo pipefail

SSH_KEY="\${EGO_SSH_KEY:-$SSH_KEY}"
SSH_HOST="\${EGO_SSH_HOST:-$SSH_HOST}"
REMOTE_BIN="\${EGO_REMOTE_BIN:-$REMOTE_BIN}"
CTRL_SOCK="\${EGO_SSH_CTRL:-/tmp/ego-browser-ssh.sock}"

remote_cmd=\$(printf '%q' "\$REMOTE_BIN")
for arg in "\$@"; do
  remote_cmd+=" \$(printf '%q' "\$arg")"
done

exec ssh -T \\
  -i "\$SSH_KEY" \\
  -o BatchMode=yes \\
  -o ConnectTimeout=10 \\
  -o ServerAliveInterval=30 \\
  -o ControlMaster=auto \\
  -o ControlPath="\$CTRL_SOCK" \\
  -o ControlPersist=10m \\
  "\$SSH_HOST" \\
  "\$remote_cmd"
EOF
)

if [[ -w "$(dirname "$DEST")" ]]; then
  printf '%s\n' "$WRAPPER_CONTENT" > "$DEST"
  chmod +x "$DEST"
else
  printf '%s\n' "$WRAPPER_CONTENT" | sudo tee "$DEST" >/dev/null
  sudo chmod +x "$DEST"
fi

echo "Verifying bridge via '$DEST skill' ..."
"$DEST" skill | tail -n 3
echo "Done! Linux can now remotely drive ego(lite) on $SSH_HOST."
