from __future__ import annotations

from fastapi import APIRouter

from api.schemas import ActionResult, ScrapeRequest
from api.services.workflows import (
  rebuild_categories,
  run_full_pipeline,
  run_scrape,
  serialize_backlog,
  serialize_worker,
  start_embed_all,
  start_summarize_all,
  stop_embed_all,
  stop_summarize_all,
)
from api.state import embed_worker_snapshot, summary_worker_snapshot


router = APIRouter(prefix="/api/actions", tags=["actions"])


def action_response(message: str) -> ActionResult:
  return ActionResult(
    message=message,
    backlog=serialize_backlog(),
    summarizeWorker=serialize_worker(summary_worker_snapshot()),
    embedWorker=serialize_worker(embed_worker_snapshot()),
  )


@router.post("/scrape", response_model=ActionResult)
def post_scrape(request: ScrapeRequest):
  result = run_scrape(
    max_items=request.max_items,
    media_batch_size=request.media_batch_size or 3,
    delay_seconds=request.delay_seconds or 1.0,
  )
  return action_response(result["message"])


@router.post("/summarize-all/start", response_model=ActionResult)
def post_summarize_all_start():
  result = start_summarize_all()
  return action_response(result["message"])


@router.post("/summarize-all/stop", response_model=ActionResult)
def post_summarize_all_stop():
  result = stop_summarize_all()
  return action_response(result["message"])


@router.post("/embed-all/start", response_model=ActionResult)
def post_embed_all_start():
  result = start_embed_all()
  return action_response(result["message"])


@router.post("/embed-all/stop", response_model=ActionResult)
def post_embed_all_stop():
  result = stop_embed_all()
  return action_response(result["message"])


@router.post("/pipeline/run", response_model=ActionResult)
def post_pipeline_run(request: ScrapeRequest):
  result = run_full_pipeline(
    max_items=request.max_items,
    media_batch_size=request.media_batch_size or 3,
    delay_seconds=request.delay_seconds or 1.0,
  )
  return action_response(result["message"])


@router.post("/categories/rebuild", response_model=ActionResult)
def post_categories_rebuild():
  result = rebuild_categories()
  return action_response(result["message"])
