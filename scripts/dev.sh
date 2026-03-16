#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

cleanup() {
  if [[ -n "${API_PID:-}" ]]; then
    kill "${API_PID}" >/dev/null 2>&1 || true
  fi
  if [[ -n "${FRONTEND_PID:-}" ]]; then
    kill "${FRONTEND_PID}" >/dev/null 2>&1 || true
  fi
}

trap cleanup EXIT INT TERM

cd "${ROOT_DIR}"

pkill -f "uvicorn api.main:app --host 127.0.0.1 --port 8000" >/dev/null 2>&1 || true
pkill -f "next dev --hostname 127.0.0.1 --port 3000" >/dev/null 2>&1 || true

if command -v lsof >/dev/null 2>&1; then
  PORT_8000_PIDS="$(lsof -tiTCP:8000 -sTCP:LISTEN || true)"
  PORT_3000_PIDS="$(lsof -tiTCP:3000 -sTCP:LISTEN || true)"
  if [[ -n "${PORT_8000_PIDS}" ]]; then
    kill ${PORT_8000_PIDS} >/dev/null 2>&1 || true
  fi
  if [[ -n "${PORT_3000_PIDS}" ]]; then
    kill ${PORT_3000_PIDS} >/dev/null 2>&1 || true
  fi
fi

sleep 1

if command -v lsof >/dev/null 2>&1; then
  PORT_8000_PIDS="$(lsof -tiTCP:8000 -sTCP:LISTEN || true)"
  PORT_3000_PIDS="$(lsof -tiTCP:3000 -sTCP:LISTEN || true)"
  if [[ -n "${PORT_8000_PIDS}" ]]; then
    kill -9 ${PORT_8000_PIDS} >/dev/null 2>&1 || true
  fi
  if [[ -n "${PORT_3000_PIDS}" ]]; then
    kill -9 ${PORT_3000_PIDS} >/dev/null 2>&1 || true
  fi
fi

sleep 1

.venv311/bin/python -m uvicorn api.main:app --host 127.0.0.1 --port 8000 &
API_PID=$!

cd "${ROOT_DIR}/frontend"
rm -rf .next
npm run dev &
FRONTEND_PID=$!

wait
