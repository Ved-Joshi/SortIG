from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from classify import (
  approve_category,
  classify_items,
  embed_pending_summary_embeddings,
  fetch_categories as fetch_categories_rows,
  merge_categories,
  reject_category,
  rename_category,
)
from config import (
  GEMINI_EMBED_BATCH_SIZE,
  GEMINI_MEDIA_BATCH_SIZE,
  GEMINI_REQUEST_DELAY_SECONDS,
  IMAGES_DIR,
  REELS_DIR,
  THUMBS_DIR,
)
from ingest import (
  backlog_counts,
  fetch_categories,
  fetch_item,
  fetch_item_category_candidates,
  fetch_items,
  fetch_items_failed_summary,
  process_media_ingest_batch,
  upsert_scraped_items,
)
from instagram_scraper import scrape_saved_items
from query import query_rag
from summarizer import summarize_items

from api.state import (
  EMBED_ALL_INTERVAL_SECONDS,
  EMBED_WORKER_LOCK,
  EMBED_WORKER_STATE,
  EVENTS_LOCK,
  SUMMARY_ALL_BATCH_SIZE,
  SUMMARY_ALL_INTERVAL_SECONDS,
  SUMMARY_WORKER_LOCK,
  SUMMARY_WORKER_STATE,
  WORKER_STOP_EVENT,
  WORKER_THREAD,
  WORKER_THREAD_LOCK,
  append_event,
  embed_worker_snapshot,
  recent_events,
  set_embed_worker_state,
  set_summary_worker_state,
  summary_worker_snapshot,
)


def is_transient_network_error(error: Exception) -> bool:
  message = str(error).lower()
  markers = [
    "nodename nor servname provided",
    "temporary failure in name resolution",
    "name or service not known",
    "failed to establish a new connection",
    "connection aborted",
    "connection reset",
    "timed out",
    "timeout",
  ]
  return any(marker in message for marker in markers)


def humanize_error(error: Exception) -> str:
  message = str(error)
  if "summary_attempts" in message and "schema cache" in message:
    return (
      "Supabase is missing the new summary-state columns. Run `supabase db push` in "
      "`/Users/vedjoshi/SortIG`, then retry."
    )
  if "quota is exhausted" in message.lower() or "resource_exhausted" in message.lower():
    return message
  if is_transient_network_error(error):
    return "Temporary network or DNS failure while contacting Gemini/Supabase."
  return message


def _approve_map() -> Dict[str, str]:
  return {row["id"]: row["name"] for row in fetch_categories_rows()}


def _preview_url_for_path(path: str | None) -> str | None:
  if not path:
    return None
  file_path = Path(path)
  if not file_path.exists():
    return None
  try:
    if REELS_DIR in file_path.parents:
      return f"/api/media/reels/{file_path.name}"
    if IMAGES_DIR in file_path.parents:
      return f"/api/media/images/{file_path.name}"
    if THUMBS_DIR in file_path.parents:
      return f"/api/media/thumbs/{file_path.name}"
  except Exception:
    return None
  return None


def serialize_backlog() -> Dict[str, int]:
  counts = backlog_counts()
  return {
    "totalItems": counts["total_items"],
    "pendingMedia": counts["pending_media"],
    "pendingSummaries": counts["pending_summaries"],
    "readySummaries": counts["ready_summaries"],
    "failedSummaries": counts["failed_summaries"],
    "pendingSummaryEmbeddings": counts["pending_summary_embeddings"],
  }


def serialize_worker(snapshot: Dict[str, Any]) -> Dict[str, Any]:
  return {
    "enabled": bool(snapshot["enabled"]),
    "state": "running" if snapshot["enabled"] else "idle",
    "processedBatches": int(snapshot["processed_batches"]),
    "processedItems": int(snapshot["processed_items"]),
    "lastMessage": str(snapshot["last_message"]),
    "lastRunStartedAt": snapshot.get("last_run_started_at"),
    "lastRunCompletedAt": snapshot.get("last_run_completed_at"),
  }


def _derive_item_title(item: Dict[str, Any]) -> str | None:
  summary_json = item.get("summary_json") or {}
  if isinstance(summary_json, dict):
    raw_title = summary_json.get("title")
    if isinstance(raw_title, str) and raw_title.strip():
      return raw_title.strip()

  for candidate in [item.get("summary_text"), item.get("caption_text"), item.get("visible_text")]:
    if not isinstance(candidate, str) or not candidate.strip():
      continue
    text = candidate.strip().replace("\n", " ")
    sentence = text.split(".")[0].strip()
    title = sentence[:96].strip()
    if title:
      return title
  return None


def _serialize_item(item: Dict, approved_names: Dict[str, str], include_full: bool = True) -> Dict[str, Any]:
  return {
    "id": item["id"],
    "instagramShortcode": item.get("instagram_shortcode") or "",
    "title": _derive_item_title(item),
    "canonicalUrl": item.get("canonical_url") or "",
    "mediaType": item.get("media_type") or "",
    "creatorHandle": item.get("creator_handle"),
    "captionText": item.get("caption_text"),
    "visibleText": item.get("visible_text"),
    "hashtags": item.get("hashtags") or [],
    "localMediaPath": item.get("local_media_path"),
    "localThumbPath": item.get("local_thumb_path"),
    "previewUrl": _preview_url_for_path(item.get("local_media_path")) or _preview_url_for_path(item.get("local_thumb_path")),
    "mediaDownloadStatus": item.get("media_download_status") or "",
    "summaryText": item.get("summary_text") if include_full else (item.get("summary_text") or "")[:280],
    "summaryJson": item.get("summary_json") if include_full else None,
    "summaryStatus": item.get("summary_status") or "",
    "summaryStrategy": item.get("summary_strategy"),
    "summaryAttempts": int(item.get("summary_attempts") or 0),
    "summaryError": item.get("summary_error"),
    "summaryErrorCode": item.get("summary_error_code"),
    "approvedCategoryId": item.get("approved_category_id"),
    "approvedCategoryName": approved_names.get(item.get("approved_category_id") or "", None),
    "metadata": item.get("metadata") if include_full else {},
    "summaryInputMetadata": item.get("summary_input_metadata") if include_full else None,
    "updatedAt": item.get("updated_at"),
  }


def serialize_item(item: Dict) -> Dict[str, Any]:
  return _serialize_item(item, _approve_map(), include_full=True)


def serialize_category(category: Dict) -> Dict[str, Any]:
  candidates = fetch_item_category_candidates()
  count = sum(1 for entry in candidates if entry["category_id"] == category["id"])
  return {
    "id": category["id"],
    "name": category["name"],
    "description": category.get("description"),
    "status": category.get("status") or "proposed",
    "candidateCount": count,
    "metadata": category.get("metadata") or {},
  }


def serialize_category_items(category_id: str) -> List[Dict[str, Any]]:
  items_by_id = {item["id"]: item for item in fetch_items()}
  matches = [
    entry
    for entry in fetch_item_category_candidates()
    if entry["category_id"] == category_id
  ]
  results: List[Dict[str, Any]] = []
  for entry in sorted(matches, key=lambda value: float(value.get("score") or 0), reverse=True):
    item = items_by_id.get(entry["item_id"])
    if not item:
      continue
    serialized = serialize_item(item)
    serialized["candidateScore"] = float(entry.get("score") or 0)
    serialized["candidateRationale"] = entry.get("rationale") or {}
    results.append(serialized)
  return results


def serialize_media_match(match: Dict[str, Any]) -> Dict[str, Any]:
  payload = dict(match)
  source_type = payload.get("source_type")
  source_file = payload.get("source_file") or ""
  preview_url = None
  if source_type == "video":
    candidate = REELS_DIR / source_file
    if candidate.exists():
      preview_url = f"/api/media/reels/{source_file}"
  elif source_type == "image":
    for root, prefix in [(IMAGES_DIR, "images"), (THUMBS_DIR, "thumbs")]:
      candidate = root / source_file
      if candidate.exists():
        preview_url = f"/api/media/{prefix}/{source_file}"
        break
  payload["previewUrl"] = preview_url
  return payload


def overview_payload() -> Dict[str, Any]:
  return {
    "backlog": serialize_backlog(),
    "summarizeWorker": serialize_worker(summary_worker_snapshot()),
    "embedWorker": serialize_worker(embed_worker_snapshot()),
    "events": recent_events(25),
  }


def _maybe_run_summarize_all_tick() -> None:
  with SUMMARY_WORKER_LOCK:
    enabled = bool(SUMMARY_WORKER_STATE["enabled"])
    last_run_completed_at = SUMMARY_WORKER_STATE.get("last_run_completed_at")
    last_run_started_at = SUMMARY_WORKER_STATE.get("last_run_started_at")
  if not enabled:
    return
  now = time.monotonic()
  if last_run_started_at and (last_run_completed_at is None or last_run_started_at > last_run_completed_at):
    return
  if last_run_completed_at is not None and (now - float(last_run_completed_at)) < SUMMARY_ALL_INTERVAL_SECONDS:
    return

  set_summary_worker_state(last_run_started_at=now, last_message="Running next Summarize All batch.")
  try:
    updated = summarize_items(
      limit=SUMMARY_ALL_BATCH_SIZE,
      pending_only=True,
      delay_seconds=GEMINI_REQUEST_DELAY_SECONDS,
    )
    ready = len([entry for entry in updated if entry.get("summary_status") == "ready"])
    with SUMMARY_WORKER_LOCK:
      SUMMARY_WORKER_STATE["processed_batches"] += 1
      SUMMARY_WORKER_STATE["processed_items"] += len(updated)
      SUMMARY_WORKER_STATE["last_run_completed_at"] = time.monotonic()
    if not updated:
      set_summary_worker_state(enabled=False, last_message="No pending summaries remain. Summarize All stopped.")
      append_event("worker", "Summarize All stopped because no pending summaries remain.")
      return
    set_summary_worker_state(
      last_message=(
        f"Processed {len(updated)} summaries in the last batch. "
        f"Ready: {ready}. Still pending/retryable: {len(updated) - ready}."
      ),
    )
    append_event("worker", "Summarize All processed a batch.", {"processed": len(updated), "ready": ready})
  except Exception as error:
    if is_transient_network_error(error):
      set_summary_worker_state(
        enabled=True,
        last_run_completed_at=time.monotonic(),
        last_message=(
          "Summarize All hit a temporary network/DNS issue. "
          f"It will retry automatically in {int(SUMMARY_ALL_INTERVAL_SECONDS)} seconds."
        ),
      )
      append_event("warning", "Summarize All hit a temporary network error.")
      return
    set_summary_worker_state(
      enabled=False,
      last_run_completed_at=time.monotonic(),
      last_message=f"Summarize All failed: {humanize_error(error)}",
    )
    append_event("error", f"Summarize All failed: {humanize_error(error)}")


def _maybe_run_embed_all_tick() -> None:
  with EMBED_WORKER_LOCK:
    enabled = bool(EMBED_WORKER_STATE["enabled"])
    last_run_completed_at = EMBED_WORKER_STATE.get("last_run_completed_at")
    last_run_started_at = EMBED_WORKER_STATE.get("last_run_started_at")
  if not enabled:
    return
  now = time.monotonic()
  if last_run_started_at and (last_run_completed_at is None or last_run_started_at > last_run_completed_at):
    return
  if last_run_completed_at is not None and (now - float(last_run_completed_at)) < EMBED_ALL_INTERVAL_SECONDS:
    return

  set_embed_worker_state(last_run_started_at=now, last_message="Running next Embed All Summaries batch.")
  try:
    result = embed_pending_summary_embeddings(batch_size=GEMINI_EMBED_BATCH_SIZE)
    processed = int(result.get("processed") or 0)
    remaining = int(result.get("remaining") or 0)
    counts = backlog_counts()
    with EMBED_WORKER_LOCK:
      EMBED_WORKER_STATE["processed_batches"] += 1
      EMBED_WORKER_STATE["processed_items"] += processed
      EMBED_WORKER_STATE["last_run_completed_at"] = time.monotonic()
    if processed == 0 and remaining == 0 and counts.get("pending_summaries", 0) > 0:
      set_embed_worker_state(enabled=True, last_message="Waiting for more ready summaries before embedding starts.")
      return
    if processed == 0 and remaining == 0:
      category_result = classify_items()
      set_embed_worker_state(
        enabled=False,
        last_message=(
          "No pending summary embeddings remain. Embed All Summaries stopped after refreshing "
          f"{category_result['category_count']} categories."
        ),
      )
      append_event("worker", "Embed All Summaries stopped and refreshed categories.", category_result)
      return
    if remaining == 0:
      category_result = classify_items()
      set_embed_worker_state(
        enabled=False,
        last_message=(
          f"Embedded {processed} summaries in the last batch. Categories refreshed to "
          f"{category_result['category_count']} proposed categories."
        ),
      )
      append_event("worker", "Embed All Summaries finished and refreshed categories.", category_result)
      return
    set_embed_worker_state(
      last_message=(
        f"Embedded {processed} summaries in the last batch. "
        f"{remaining} pending summary embeddings remain."
      ),
    )
    append_event("worker", "Embed All Summaries processed a batch.", result)
  except Exception as error:
    if is_transient_network_error(error):
      set_embed_worker_state(
        enabled=True,
        last_run_completed_at=time.monotonic(),
        last_message=(
          "Embed All Summaries hit a temporary network/DNS issue. "
          f"It will retry automatically in {int(EMBED_ALL_INTERVAL_SECONDS)} seconds."
        ),
      )
      append_event("warning", "Embed All Summaries hit a temporary network error.")
      return
    set_embed_worker_state(
      enabled=False,
      last_run_completed_at=time.monotonic(),
      last_message=f"Embed All Summaries failed: {humanize_error(error)}",
    )
    append_event("error", f"Embed All Summaries failed: {humanize_error(error)}")


def worker_loop() -> None:
  while not WORKER_STOP_EVENT.is_set():
    _maybe_run_summarize_all_tick()
    _maybe_run_embed_all_tick()
    WORKER_STOP_EVENT.wait(1.0)


def ensure_worker_thread() -> None:
  from api import state

  with WORKER_THREAD_LOCK:
    if state.WORKER_THREAD and state.WORKER_THREAD.is_alive():
      return
    WORKER_STOP_EVENT.clear()
    state.WORKER_THREAD = threading.Thread(target=worker_loop, daemon=True, name="sortig-api-workers")
    state.WORKER_THREAD.start()


def stop_worker_thread() -> None:
  WORKER_STOP_EVENT.set()


def start_summarize_all() -> Dict[str, Any]:
  with SUMMARY_WORKER_LOCK:
    already_running = bool(SUMMARY_WORKER_STATE["enabled"])
  if already_running:
    return {"message": "Summarize All is already running."}
  set_summary_worker_state(
    enabled=True,
    last_run_started_at=None,
    last_run_completed_at=None,
    last_message=(
      f"Summarize All started. It will process up to {SUMMARY_ALL_BATCH_SIZE} summaries every "
      f"{int(SUMMARY_ALL_INTERVAL_SECONDS)} seconds."
    ),
  )
  append_event("action", "Summarize All started.")
  _maybe_run_summarize_all_tick()
  return {"message": "Summarize All started."}


def stop_summarize_all() -> Dict[str, Any]:
  set_summary_worker_state(enabled=False, last_message="Summarize All stopped.")
  append_event("action", "Summarize All stopped.")
  return {"message": "Summarize All stopped."}


def start_embed_all() -> Dict[str, Any]:
  with EMBED_WORKER_LOCK:
    already_running = bool(EMBED_WORKER_STATE["enabled"])
  if already_running:
    return {"message": "Embed All Summaries is already running."}
  set_embed_worker_state(
    enabled=True,
    last_run_started_at=None,
    last_run_completed_at=None,
    last_message=(
      f"Embed All Summaries started. It will process up to {GEMINI_EMBED_BATCH_SIZE} summary embeddings every "
      f"{int(EMBED_ALL_INTERVAL_SECONDS)} seconds."
    ),
  )
  append_event("action", "Embed All Summaries started.")
  _maybe_run_embed_all_tick()
  return {"message": "Embed All Summaries started."}


def stop_embed_all() -> Dict[str, Any]:
  set_embed_worker_state(enabled=False, last_message="Embed All Summaries stopped.")
  append_event("action", "Embed All Summaries stopped.")
  return {"message": "Embed All Summaries stopped."}


def run_scrape(max_items: int | None = None, media_batch_size: int = GEMINI_MEDIA_BATCH_SIZE, delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS) -> Dict[str, Any]:
  limit = int(max_items) if max_items else None
  items = scrape_saved_items(max_items=limit, video_only=False)
  stored = upsert_scraped_items(items)
  media_result = process_media_ingest_batch(
    limit=media_batch_size,
    delay_seconds=delay_seconds,
    item_ids=[item["id"] for item in stored],
  )
  message = (
    f"Scraped {len(items)} saved items. Stored or updated {len(stored)} items. "
    f"Processed {media_result['processed']} media embedding jobs; {media_result['remaining']} remain."
  )
  append_event("action", message)
  return {"message": message}


def run_full_pipeline(max_items: int | None = None, media_batch_size: int = GEMINI_MEDIA_BATCH_SIZE, delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS) -> Dict[str, Any]:
  scrape_result = run_scrape(max_items=max_items, media_batch_size=media_batch_size, delay_seconds=delay_seconds)
  summarize_result = start_summarize_all()
  embed_result = start_embed_all()
  message = f"{scrape_result['message']} {summarize_result['message']} {embed_result['message']}"
  append_event("action", "Full pipeline started.")
  return {"message": message}


def rebuild_categories() -> Dict[str, Any]:
  result = classify_items()
  message = (
    f"Created {result['category_count']} proposed categories from {result['cluster_count']} clusters and "
    f"wrote {result['assignment_count']} candidate assignments."
  )
  append_event("action", message, result)
  return {"message": message}


def retry_item_summary(item_id: str) -> Dict[str, Any]:
  updated = summarize_items(item_ids=[item_id], limit=1, pending_only=False, delay_seconds=GEMINI_REQUEST_DELAY_SECONDS)
  ready = len([entry for entry in updated if entry.get("summary_status") == "ready"])
  message = f"Retried summary for item {item_id}. Ready after retry: {ready}."
  append_event("action", message)
  return {"message": message}


def approve_all_categories() -> Dict[str, Any]:
  proposed = fetch_categories(status="proposed")
  for category in proposed:
    approve_category(category["id"])
  message = f"Approved {len(proposed)} categories."
  append_event("action", message)
  return {"message": message}


def list_items(
  summary_status: Optional[str] = None,
  media_type: Optional[str] = None,
  creator: Optional[str] = None,
  search: Optional[str] = None,
  limit: int = 100,
  cursor: Optional[str] = None,
) -> Dict[str, Any]:
  items = fetch_items()
  approved_names = _approve_map()
  if summary_status:
    items = [item for item in items if (item.get("summary_status") or "") == summary_status]
  if media_type:
    items = [item for item in items if (item.get("media_type") or "") == media_type]
  if creator:
    items = [item for item in items if (item.get("creator_handle") or "").lower() == creator.lower()]
  if search:
    search_lower = search.lower()
    items = [
      item
      for item in items
      if search_lower in (item.get("summary_text") or "").lower()
      or search_lower in (item.get("caption_text") or "").lower()
      or search_lower in (item.get("instagram_shortcode") or "").lower()
    ]
  offset = 0
  if cursor:
    try:
      offset = max(0, int(cursor))
    except ValueError:
      offset = 0
  page = items[offset : offset + limit]
  next_cursor = offset + limit if offset + limit < len(items) else None
  return {
    "items": [_serialize_item(item, approved_names, include_full=False) for item in page],
    "nextCursor": str(next_cursor) if next_cursor is not None else None,
    "total": len(items),
  }


def list_categories() -> List[Dict[str, Any]]:
  return [serialize_category(category) for category in fetch_categories_rows()]


def search_payload(question: str, top_k: int = 5, source_type: Optional[str] = None) -> Dict[str, Any]:
  answer, payload = query_rag(question, top_k=top_k, source_type=source_type)
  return {
    "answer": answer,
    "itemMatches": payload["item_matches"],
    "categoryMatches": payload["category_matches"],
    "mediaMatches": [serialize_media_match(match) for match in payload["media_matches"]],
    "context": payload["context"],
  }
