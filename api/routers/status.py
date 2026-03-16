from __future__ import annotations

import asyncio
import json

from fastapi import APIRouter
from fastapi.responses import StreamingResponse

from api.services.workflows import overview_payload, serialize_backlog, serialize_worker
from api.state import embed_worker_snapshot, events_after, recent_events, summary_worker_snapshot


router = APIRouter(prefix="/api/status", tags=["status"])


@router.get("/backlog")
def get_backlog():
  return serialize_backlog()


@router.get("/workers")
def get_workers():
  return {
    "summarizeWorker": serialize_worker(summary_worker_snapshot()),
    "embedWorker": serialize_worker(embed_worker_snapshot()),
  }


@router.get("/overview")
def get_overview():
  return overview_payload()


@router.get("/events")
async def get_events():
  async def event_stream():
    last_id = 0
    initial = recent_events(25)
    for event in initial:
      last_id = max(last_id, int(event["id"]))
      yield f"data: {json.dumps(event)}\n\n"
    while True:
      new_events = events_after(last_id)
      if new_events:
        for event in new_events:
          last_id = max(last_id, int(event["id"]))
          yield f"data: {json.dumps(event)}\n\n"
      else:
        yield "event: ping\ndata: {}\n\n"
      await asyncio.sleep(5)

  return StreamingResponse(event_stream(), media_type="text/event-stream")
