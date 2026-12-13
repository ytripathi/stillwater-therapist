#!/bin/zsh
set -e

cd "$(dirname "$0")"
PORT="${PORT:-3471}"
URL="http://127.0.0.1:${PORT}"

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

echo ""
echo "  Stillwater — Private Local Therapist"
echo "  ------------------------------------"

# 1. Ensure local Ollama is running (100% on-device AI)
if command -v ollama >/dev/null 2>&1; then
  if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
    echo "  Starting local Ollama engine in the background..."
    nohup ollama serve >/tmp/stillwater-ollama.log 2>&1 &
    sleep 2
  fi
else
  echo "  Note: Ollama was not found in PATH. Install Ollama to enable offline AI chat."
fi

# 2. If Stillwater is already running, just open the browser
if curl -sf "${URL}/api/status" >/dev/null 2>&1; then
  echo "  Stillwater is already running at ${URL}. Opening in your browser..."
  open "${URL}"
  exit 0
fi

# 3. Open browser once local server is listening
(
  for i in {1..30}; do
    if curl -sf "${URL}/api/status" >/dev/null 2>&1; then
      open "${URL}"
      break
    fi
    sleep 0.25
  done
) &

echo "  Starting encrypted local server on ${URL}..."
echo "  Keep this window open while using Stillwater (press Ctrl+C to stop and lock)."
echo ""

exec node server/index.js
