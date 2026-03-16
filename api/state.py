from __future__ import annotations

import threading
import time
from collections import deque
from typing import Any, Deque, Dict, List


SUMMARY_ALL_BATCH_SIZE = 5
SUMMARY_ALL_INTERVAL_SECONDS = 60.0
EMBED_ALL_INTERVAL_SECONDS = 60.0

SUMMARY_WORKER_LOCK = threading.Lock()
SUMMARY_WORKER_STATE: Dict[str, Any] = {
  "enabled": False,
  "last_message": "Idle.",
  "processed_batches": 0,
  "processed_items": 0,
  "last_run_started_at": None,
  "last_run_completed_at": None,
}

EMBED_WORKER_LOCK = threading.Lock()
EMBED_WORKER_STATE: Dict[str, Any] = {
  "enabled": False,
  "last_message": "Idle.",
  "processed_batches": 0,
  "processed_items": 0,
  "last_run_started_at": None,
  "last_run_completed_at": None,
}

EVENTS_LOCK = threading.Lock()
EVENTS: Deque[Dict[str, Any]] = deque(maxlen=200)
EVENT_COUNTER = 0

WORKER_THREAD_LOCK = threading.Lock()
WORKER_THREAD: threading.Thread | None = None
WORKER_STOP_EVENT = threading.Event()


def _utc_iso_from_monotonic(_: float | None) -> str | None:
  if _ is None:
    return None
  return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def append_event(kind: str, message: str, data: Dict[str, Any] | None = None) -> Dict[str, Any]:
  global EVENT_COUNTER
  with EVENTS_LOCK:
    EVENT_COUNTER += 1
    event = {
      "id": EVENT_COUNTER,
      "kind": kind,
      "message": message,
      "data": data or {},
      "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    EVENTS.append(event)
    return event


def recent_events(limit: int = 50) -> List[Dict[str, Any]]:
  with EVENTS_LOCK:
    return list(EVENTS)[-limit:]


def events_after(last_id: int) -> List[Dict[str, Any]]:
  with EVENTS_LOCK:
    return [event for event in EVENTS if int(event["id"]) > last_id]


def summary_worker_snapshot() -> Dict[str, Any]:
  with SUMMARY_WORKER_LOCK:
    snapshot = dict(SUMMARY_WORKER_STATE)
  snapshot["state"] = "running" if snapshot["enabled"] else "idle"
  return snapshot


def embed_worker_snapshot() -> Dict[str, Any]:
  with EMBED_WORKER_LOCK:
    snapshot = dict(EMBED_WORKER_STATE)
  snapshot["state"] = "running" if snapshot["enabled"] else "idle"
  return snapshot


def set_summary_worker_state(**patch: Any) -> None:
  with SUMMARY_WORKER_LOCK:
    SUMMARY_WORKER_STATE.update(patch)


def set_embed_worker_state(**patch: Any) -> None:
  with EMBED_WORKER_LOCK:
    EMBED_WORKER_STATE.update(patch)
