"""Gradio UI for the SortIG personal multimodal RAG workflow."""

from __future__ import annotations

import sys
import threading
import time
from pathlib import Path
from typing import Dict, List, Tuple

APP_ROOT = Path(__file__).resolve().parent
RECOMMENDED_PYTHON = APP_ROOT / ".venv311" / "bin" / "python"

if sys.version_info < (3, 11):
  raise SystemExit(
    f"SortIG requires Python 3.11+. Current interpreter: {sys.executable} ({sys.version.split()[0]}). "
    f"Run `{RECOMMENDED_PYTHON} app.py` instead."
  )

import gradio as gr

from classify import (
  approve_category,
  classify_items,
  embed_pending_summary_embeddings,
  fetch_categories,
  merge_categories,
  reject_category,
  rename_category,
)
from config import (
  GEMINI_EMBED_BATCH_SIZE,
  GEMINI_MEDIA_BATCH_SIZE,
  GEMINI_REQUEST_DELAY_SECONDS,
  GEMINI_SUMMARY_BATCH_SIZE,
  IMAGES_DIR,
  REELS_DIR,
  THUMBS_DIR,
)
from ingest import (
  backlog_counts,
  fetch_item_category_candidates,
  fetch_items_failed_summary,
  fetch_items,
  process_media_ingest_batch,
  upsert_scraped_items,
)
from instagram_scraper import scrape_saved_items
from query import query_rag
from summarizer import summarize_items


LIBRARY_HEADERS = [
  "Shortcode",
  "Type",
  "Creator",
  "Summary Status",
  "Summary Strategy",
  "Summary Attempts",
  "Summary Source",
  "Approved Category",
  "Summary",
  "Media Status",
  "Last Summary Error",
]
CATEGORY_HEADERS = ["ID", "Name", "Status", "Description", "Candidate Count"]
CANDIDATE_HEADERS = ["Item ID", "Category ID", "Score", "Rationale"]
SUMMARY_ALL_BATCH_SIZE = 5
SUMMARY_ALL_INTERVAL_SECONDS = 60.0
EMBED_ALL_BATCH_SIZE = GEMINI_EMBED_BATCH_SIZE
EMBED_ALL_INTERVAL_SECONDS = 60.0
SUMMARY_WORKER_LOCK = threading.Lock()
SUMMARY_WORKER_STATE = {
  "enabled": False,
  "last_message": "Idle.",
  "processed_batches": 0,
  "processed_items": 0,
  "last_run_started_at": None,
  "last_run_completed_at": None,
}
EMBED_WORKER_LOCK = threading.Lock()
EMBED_WORKER_STATE = {
  "enabled": False,
  "last_message": "Idle.",
  "processed_batches": 0,
  "processed_items": 0,
  "last_run_started_at": None,
  "last_run_completed_at": None,
}
HAS_GRADIO_TIMER = hasattr(gr, "Timer")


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


def coerce_max_items(value) -> int | None:
  if value in (None, "", 0):
    return None
  try:
    normalized = int(value)
  except (TypeError, ValueError):
    return None
  return normalized if normalized > 0 else None


def summary_worker_status_text() -> str:
  with SUMMARY_WORKER_LOCK:
    status = dict(SUMMARY_WORKER_STATE)
  state = "running" if status["enabled"] else "idle"
  return (
    f"Summarize All worker: {state} | Batches processed: {status['processed_batches']} | "
    f"Items processed: {status['processed_items']} | Last update: {status['last_message']}"
  )


def set_summary_worker_state(**patch) -> None:
  with SUMMARY_WORKER_LOCK:
    SUMMARY_WORKER_STATE.update(patch)


def embed_worker_status_text() -> str:
  with EMBED_WORKER_LOCK:
    status = dict(EMBED_WORKER_STATE)
  state = "running" if status["enabled"] else "idle"
  return (
    f"Embed All Summaries worker: {state} | Batches processed: {status['processed_batches']} | "
    f"Items processed: {status['processed_items']} | Last update: {status['last_message']}"
  )


def set_embed_worker_state(**patch) -> None:
  with EMBED_WORKER_LOCK:
    EMBED_WORKER_STATE.update(patch)


def maybe_run_summarize_all_tick() -> None:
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
    not_ready = len(updated) - ready
    with SUMMARY_WORKER_LOCK:
      SUMMARY_WORKER_STATE["processed_batches"] += 1
      SUMMARY_WORKER_STATE["processed_items"] += len(updated)
      SUMMARY_WORKER_STATE["last_run_completed_at"] = time.monotonic()
    if not updated:
      set_summary_worker_state(
        enabled=False,
        last_message="No pending summaries remain. Summarize All stopped.",
      )
      return
    set_summary_worker_state(
      last_message=(
        f"Processed {len(updated)} summaries in the last batch. "
        f"Ready: {ready}. Still pending/retryable: {not_ready}."
      ),
    )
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
      return
    set_summary_worker_state(
      enabled=False,
      last_run_completed_at=time.monotonic(),
      last_message=f"Summarize All failed: {humanize_error(error)}",
    )


def maybe_run_embed_all_tick() -> None:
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
    result = embed_pending_summary_embeddings(batch_size=EMBED_ALL_BATCH_SIZE)
    processed = int(result.get("processed") or 0)
    remaining = int(result.get("remaining") or 0)
    counts = backlog_counts()
    with EMBED_WORKER_LOCK:
      EMBED_WORKER_STATE["processed_batches"] += 1
      EMBED_WORKER_STATE["processed_items"] += processed
      EMBED_WORKER_STATE["last_run_completed_at"] = time.monotonic()
    if processed == 0 and remaining == 0 and counts.get("pending_summaries", 0) > 0:
      set_embed_worker_state(
        enabled=True,
        last_message="Waiting for more ready summaries before embedding starts.",
      )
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
      return
    set_embed_worker_state(
      last_message=(
        f"Embedded {processed} summaries in the last batch. "
        f"{remaining} pending summary embeddings remain."
      ),
    )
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
      return
    set_embed_worker_state(
      enabled=False,
      last_run_completed_at=time.monotonic(),
      last_message=f"Embed All Summaries failed: {humanize_error(error)}",
    )


def start_summarize_all():
  with SUMMARY_WORKER_LOCK:
    already_running = bool(SUMMARY_WORKER_STATE["enabled"])
  if already_running:
    return "Summarize All is already running."
  set_summary_worker_state(
    enabled=True,
    last_run_started_at=None,
    last_run_completed_at=None,
    last_message=(
      f"Summarize All started. It will process up to {SUMMARY_ALL_BATCH_SIZE} summaries every "
      f"{int(SUMMARY_ALL_INTERVAL_SECONDS)} seconds."
    ),
  )
  return summary_worker_status_text()


def start_embed_all():
  with EMBED_WORKER_LOCK:
    already_running = bool(EMBED_WORKER_STATE["enabled"])
  if already_running:
    return "Embed All Summaries is already running."
  set_embed_worker_state(
    enabled=True,
    last_run_started_at=None,
    last_run_completed_at=None,
    last_message=(
      f"Embed All Summaries started. It will process up to {EMBED_ALL_BATCH_SIZE} summary embeddings every "
      f"{int(EMBED_ALL_INTERVAL_SECONDS)} seconds."
    ),
  )
  return embed_worker_status_text()


def start_summarize_all_ui():
  start_message = start_summarize_all()
  maybe_run_summarize_all_tick()
  return scrape_outputs(start_message)


def start_embed_all_ui():
  start_message = start_embed_all()
  maybe_run_embed_all_tick()
  return scrape_outputs(start_message)


def safe_items() -> List[Dict]:
  try:
    return fetch_items()
  except Exception:
    return []


def safe_categories() -> List[Dict]:
  try:
    return fetch_categories()
  except Exception:
    return []


def safe_candidates() -> List[Dict]:
  try:
    return fetch_item_category_candidates()
  except Exception:
    return []


def category_map() -> Dict[str, Dict]:
  return {category["id"]: category for category in safe_categories()}


def category_choices() -> List[Tuple[str, str]]:
  return [(f"{category['name']} [{category['status']}]", category["id"]) for category in safe_categories()]


def item_choices() -> List[Tuple[str, str]]:
  return [
    (
      f"{item.get('instagram_shortcode')} · {item.get('media_type')} · @{item.get('creator_handle') or 'unknown'}",
      item["id"],
    )
    for item in safe_items()
  ]


def approved_category_name(item: Dict, categories: Dict[str, Dict]) -> str:
  category_id = item.get("approved_category_id")
  if not category_id:
    return ""
  return categories.get(category_id, {}).get("name", "")


def library_rows() -> List[List[str]]:
  categories = category_map()
  return [
    [
      item.get("instagram_shortcode", ""),
      item.get("media_type", ""),
      item.get("creator_handle", ""),
      item.get("summary_status", ""),
      item.get("summary_strategy", ""),
      str(item.get("summary_attempts") or 0),
      (item.get("summary_json") or {}).get("summary_source", ""),
      approved_category_name(item, categories),
      (item.get("summary_text") or "")[:240],
      item.get("media_download_status", ""),
      item.get("summary_error", "") or "",
    ]
    for item in safe_items()
  ]


def category_rows() -> List[List[str]]:
  counts: Dict[str, int] = {}
  for candidate in safe_candidates():
    counts[candidate["category_id"]] = counts.get(candidate["category_id"], 0) + 1
  return [
    [
      category["id"],
      category["name"],
      category["status"],
      (category.get("description") or "")[:180],
      str(counts.get(category["id"], 0)),
    ]
    for category in safe_categories()
  ]


def candidate_rows() -> List[List[str]]:
  rows: List[List[str]] = []
  for candidate in safe_candidates():
    rows.append(
      [
        candidate["item_id"],
        candidate["category_id"],
        f"{float(candidate.get('score') or 0):.3f}",
        str(candidate.get("rationale") or {}),
      ]
    )
  return rows


def backlog_status_text() -> str:
  try:
    counts = backlog_counts()
  except Exception as error:
    return f"Backlog unavailable: {error}"
  return (
    f"Total items: {counts['total_items']} | Pending media embeddings: {counts['pending_media']} | "
    f"Pending summaries: {counts['pending_summaries']} | Ready summaries: {counts.get('ready_summaries', 0)} | "
    f"Failed summaries: {counts.get('failed_summaries', 0)} | Pending summary embeddings: {counts['pending_summary_embeddings']}"
  )


def refresh_all_views():
  return (
    library_rows(),
    category_rows(),
    candidate_rows(),
    gr.update(choices=item_choices()),
    gr.update(choices=category_choices()),
    gr.update(choices=category_choices()),
  )


def run_scrape(
  max_items: int | None = None,
  media_batch_size: int = GEMINI_MEDIA_BATCH_SIZE,
  delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS,
  video_only: bool = False,
):
  limit = coerce_max_items(max_items)
  lines = ["Starting Instagram scrape."]
  try:
    items = scrape_saved_items(max_items=limit, video_only=video_only)
    lines.append(
      f"Scraped {len(items)} saved {'video ' if video_only else ''}items from Instagram."
    )
    stored = upsert_scraped_items(items)
    lines.append(f"Stored or updated {len(stored)} items in Supabase.")
    media_result = process_media_ingest_batch(limit=media_batch_size, delay_seconds=delay_seconds, item_ids=[item["id"] for item in stored])
    lines.append(
      f"Processed {media_result['processed']} native media/text embedding jobs from this scrape batch. "
      f"{media_result['remaining']} scraped items from this batch still need media ingestion."
    )
    lines.append(backlog_status_text())
  except Exception as error:
    lines.append(f"Scrape failed: {error}")
  return ("\n".join(lines),) + refresh_all_views()


def run_summaries(summary_batch_size: int = GEMINI_SUMMARY_BATCH_SIZE, delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS):
  try:
    updated = summarize_items(limit=summary_batch_size, pending_only=True, delay_seconds=delay_seconds)
    ready = len([entry for entry in updated if entry.get("summary_status") == "ready"])
    not_ready = len(updated) - ready
    return (
      f"Processed {len(updated)} pending summary jobs in this batch. Ready: {ready}. Still failing/retryable: {not_ready}.\n{backlog_status_text()}",
    ) + refresh_all_views()
  except Exception as error:
    return (f"Summary refresh failed: {humanize_error(error)}",) + refresh_all_views()


def run_retry_failed_summaries(
  summary_batch_size: int = GEMINI_SUMMARY_BATCH_SIZE,
  delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS,
):
  try:
    failed_items = fetch_items_failed_summary(limit=summary_batch_size, retryable_only=True)
    updated = summarize_items(
      item_ids=[item["id"] for item in failed_items],
      limit=summary_batch_size,
      pending_only=False,
      delay_seconds=delay_seconds,
    )
    ready = len([entry for entry in updated if entry.get("summary_status") == "ready"])
    return (
      f"Retried {len(updated)} failed summary jobs. Ready after retry: {ready}.\n{backlog_status_text()}",
    ) + refresh_all_views()
  except Exception as error:
    return (f"Retry failed summaries failed: {humanize_error(error)}",) + refresh_all_views()


def run_classification():
  try:
    result = classify_items()
    message = (
      f"Created {result['category_count']} proposed categories from {result['cluster_count']} clusters and "
      f"wrote {result['assignment_count']} candidate assignments."
    )
  except Exception as error:
    message = f"Classification failed: {error}"
  return (message,) + refresh_all_views()


def run_next_batch(
  media_batch_size: int = GEMINI_MEDIA_BATCH_SIZE,
  summary_batch_size: int = GEMINI_SUMMARY_BATCH_SIZE,
  delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS,
):
  lines = [backlog_status_text()]
  try:
    media_result = process_media_ingest_batch(limit=media_batch_size, delay_seconds=delay_seconds)
    lines.append(
      f"Processed {media_result['processed']} pending media embedding jobs. "
      f"{media_result['remaining']} media jobs remain."
    )
    summaries = summarize_items(limit=summary_batch_size, pending_only=True, delay_seconds=delay_seconds)
    ready = len([entry for entry in summaries if entry.get("summary_status") == "ready"])
    lines.append(f"Processed {len(summaries)} pending summary jobs. Ready: {ready}.")
    result = classify_items()
    lines.append(
      f"Category refresh touched {result['cluster_count']} clusters, created {result['category_count']} proposed categories, "
      f"and wrote {result['assignment_count']} candidate assignments."
    )
    lines.append(backlog_status_text())
  except Exception as error:
    lines.append(f"Batch processing failed: {humanize_error(error)}")
  return ("\n".join(lines),) + refresh_all_views()


def run_full_pipeline(
  max_items: int | None = None,
  media_batch_size: int = GEMINI_MEDIA_BATCH_SIZE,
  summary_batch_size: int = GEMINI_SUMMARY_BATCH_SIZE,
  delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS,
  video_only: bool = False,
):
  limit = coerce_max_items(max_items)
  lines = ["Starting full pipeline run."]
  try:
    items = scrape_saved_items(max_items=limit, video_only=video_only)
    lines.append(
      f"Scraped {len(items)} saved {'video ' if video_only else ''}items from Instagram."
    )
    stored = upsert_scraped_items(items)
    lines.append(f"Stored or updated {len(stored)} items in Supabase.")
    media_result = process_media_ingest_batch(limit=media_batch_size, delay_seconds=delay_seconds, item_ids=[item["id"] for item in stored])
    lines.append(
      f"Processed {media_result['processed']} media embedding jobs from the scraped batch. "
      f"{media_result['remaining']} scraped items from this batch still need media ingestion."
    )
    summaries = summarize_items(
      [item["id"] for item in stored],
      limit=summary_batch_size,
      pending_only=True,
      delay_seconds=delay_seconds,
    )
    ready = len([entry for entry in summaries if entry.get("summary_status") == "ready"])
    lines.append(f"Processed {len(summaries)} summary jobs from the scraped batch. Ready: {ready}.")
    result = classify_items()
    lines.append(
      f"Created {result['category_count']} proposed categories from {result['cluster_count']} clusters and "
      f"wrote {result['assignment_count']} candidate assignments."
    )
    lines.append(backlog_status_text())
  except Exception as error:
    lines.append(f"Full pipeline failed: {humanize_error(error)}")
  return ("\n".join(lines),) + refresh_all_views()


def item_details(item_id: str):
  items_by_id = {item["id"]: item for item in safe_items()}
  item = items_by_id.get(item_id)
  if not item:
    return "", {}, None, ""

  preview_path = None
  local_media_path = item.get("local_media_path")
  local_thumb_path = item.get("local_thumb_path")
  if local_media_path and Path(local_media_path).exists():
    preview_path = local_media_path
  elif local_thumb_path and Path(local_thumb_path).exists():
    preview_path = local_thumb_path

  approved_category = approved_category_name(item, category_map())
  metadata = item.get("metadata") or {}
  details = [
    f"URL: {item.get('canonical_url', '')}",
    f"Creator: @{item.get('creator_handle') or 'unknown'}",
    f"Hashtags: {' '.join(item.get('hashtags') or [])}",
    f"Summary status: {item.get('summary_status', '')}",
    f"Summary strategy: {item.get('summary_strategy', '')}",
    f"Summary attempts: {item.get('summary_attempts', 0)}",
    f"Summary source: {(item.get('summary_json') or {}).get('summary_source', '')}",
    f"Generation path: {(item.get('summary_json') or {}).get('generation_path', '')}",
    f"Chunk count: {(item.get('summary_json') or {}).get('chunk_count', 0)}",
    f"Summary error code: {item.get('summary_error_code', '')}",
    f"Summary error: {item.get('summary_error', '')}",
    f"Approved category: {approved_category}",
    f"Media status: {item.get('media_download_status', '')}",
    f"Summary input metadata: {item.get('summary_input_metadata') or {}}",
    f"Metadata: {metadata}",
  ]
  return item.get("summary_text", ""), item.get("summary_json", {}), preview_path, "\n".join(details)


def category_sample_items(category_id: str) -> str:
  if not category_id:
    return ""
  candidates = [entry for entry in safe_candidates() if entry["category_id"] == category_id]
  items_by_id = {item["id"]: item for item in safe_items()}
  lines: List[str] = []
  for candidate in sorted(candidates, key=lambda entry: float(entry.get("score") or 0), reverse=True)[:8]:
    item = items_by_id.get(candidate["item_id"])
    if not item:
      continue
    lines.append(
      f"{item.get('instagram_shortcode')} · score {float(candidate.get('score') or 0):.3f}\n"
      f"{(item.get('summary_text') or '')[:220]}"
    )
  return "\n\n".join(lines)


def approve_selected_category(category_id: str):
  if not category_id:
    return ("Select a category first.",) + refresh_all_views()
  category = approve_category(category_id)
  return (f"Approved category {category['name']}.",) + refresh_all_views()


def reject_selected_category(category_id: str):
  if not category_id:
    return ("Select a category first.",) + refresh_all_views()
  category = reject_category(category_id)
  return (f"Rejected category {category['name']}.",) + refresh_all_views()


def rename_selected_category(category_id: str, new_name: str):
  if not category_id or not new_name.strip():
    return ("Select a category and provide a new name.",) + refresh_all_views()
  category = rename_category(category_id, new_name)
  return (f"Renamed category to {category['name']}.",) + refresh_all_views()


def merge_selected_categories(source_id: str, target_id: str):
  if not source_id or not target_id:
    return ("Select both source and target categories.",) + refresh_all_views()
  merge_categories(source_id, target_id)
  return ("Merged categories.",) + refresh_all_views()


def search(question: str, top_k: int, source_filter: str):
  if not question.strip():
    return "Please enter a question.", "", None, []

  filter_type = None if source_filter == "All" else source_filter.lower()
  try:
    answer, payload = query_rag(question, top_k=int(top_k), source_type=filter_type)
  except Exception as error:
    return f"Search failed: {error}", "", None, []

  sources_md = ""
  top_video = None
  image_previews: List[str] = []

  for match in payload["category_matches"][:3]:
    sources_md += (
      f"### Category: {match.get('name')}\n"
      f"Similarity: {match.get('similarity', 0):.3f}\n\n"
      f"{match.get('description', '')}\n\n---\n\n"
    )

  for match in payload["item_matches"][:5]:
    sources_md += (
      f"### Item {match.get('instagram_shortcode') or match.get('id')}\n"
      f"Similarity: {match.get('similarity', 0):.3f}\n\n"
      f"{match.get('summary_text', '')}\n\n---\n\n"
    )

  for match in payload["media_matches"][:5]:
    sources_md += (
      f"### {match['source_type'].upper()} {match.get('source_file')}\n"
      f"Similarity: {match.get('similarity', 0):.3f}\n\n"
      f"{match.get('content', '')}\n\n---\n\n"
    )
    source_type = match.get("source_type")
    source_file = match.get("source_file") or ""
    if source_type == "video" and top_video is None:
      candidate = REELS_DIR / source_file
      if candidate.exists():
        top_video = str(candidate)
    elif source_type == "image":
      for root in [IMAGES_DIR, THUMBS_DIR]:
        candidate = root / source_file
        if candidate.exists():
          image_previews.append(str(candidate))
          break

  return answer, sources_md, top_video, image_previews


def scrape_outputs(message: str):
  rows, categories, candidates, item_update, category_update, merge_update = refresh_all_views()
  return (
    message,
    backlog_status_text(),
    summary_worker_status_text(),
    embed_worker_status_text(),
    rows,
    rows,
    categories,
    categories,
    candidates,
    item_update,
    category_update,
    merge_update,
  )


def periodic_refresh_ui(current_log: str, selected_item_id: str | None, selected_category_id: str | None, current_category_status: str):
  maybe_run_summarize_all_tick()
  maybe_run_embed_all_tick()
  rows, categories, candidates, _, _, _ = refresh_all_views()
  item_detail = item_details(selected_item_id) if selected_item_id else ("", {}, None, "")
  category_samples_text = category_sample_items(selected_category_id) if selected_category_id else ""

  valid_item_ids = {item[1] for item in item_choices()}
  valid_category_ids = {choice[1] for choice in category_choices()}

  selected_item_value = selected_item_id if selected_item_id in valid_item_ids else None
  selected_category_value = selected_category_id if selected_category_id in valid_category_ids else None

  return (
    current_log,
    backlog_status_text(),
    summary_worker_status_text(),
    embed_worker_status_text(),
    rows,
    rows,
    categories,
    categories,
    candidates,
    gr.update(choices=item_choices(), value=selected_item_value),
    gr.update(choices=category_choices(), value=selected_category_value),
    gr.update(choices=category_choices(), value=selected_category_value),
    item_detail[0],
    item_detail[1],
    item_detail[2],
    item_detail[3],
    category_samples_text,
    current_category_status,
  )


def run_scrape_ui(max_items: int | None = None, media_batch_size: int = GEMINI_MEDIA_BATCH_SIZE, delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS):
  message, *_ = run_scrape(max_items, media_batch_size, delay_seconds)
  return scrape_outputs(message)


def run_full_pipeline_ui(
  max_items: int | None = None,
  media_batch_size: int = GEMINI_MEDIA_BATCH_SIZE,
  delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS,
):
  message, *_ = run_scrape(max_items, media_batch_size, delay_seconds)
  summary_start = start_summarize_all()
  embed_start = start_embed_all()
  maybe_run_summarize_all_tick()
  maybe_run_embed_all_tick()
  return scrape_outputs(f"{message}\n{summary_start}\n{embed_start}")


def run_classification_ui():
  message, *_ = run_classification()
  return scrape_outputs(message)


def rebuild_categories_ui():
  message, *_ = run_classification()
  return (message,) + scrape_outputs(message)


def retry_selected_item_summary_ui(item_id: str, delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS):
  if not item_id:
    return scrape_outputs("Select an item first.")
  try:
    updated = summarize_items(item_ids=[item_id], limit=1, pending_only=False, delay_seconds=delay_seconds)
    status = "Retried selected item summary." if updated else "No summary work was done for the selected item."
    return scrape_outputs(f"{status}\n{backlog_status_text()}")
  except Exception as error:
    return scrape_outputs(f"Retry selected item failed: {humanize_error(error)}")


def refresh_library_ui():
  rows, _, _, item_update, _, _ = refresh_all_views()
  return rows, item_update


def refresh_categories_ui():
  _, categories, candidates, _, category_update, merge_update = refresh_all_views()
  return categories, category_update, merge_update, candidates


def approve_selected_category_ui(category_id: str):
  status, *_ = approve_selected_category(category_id)
  return (status,) + scrape_outputs(status)


def approve_all_categories_ui():
  proposed = fetch_categories(status="proposed")
  if not proposed:
    message = "No proposed categories to approve."
    return (message,) + scrape_outputs(message)
  for category in proposed:
    approve_category(category["id"])
  message = f"Approved {len(proposed)} categories."
  return (message,) + scrape_outputs(message)


def reject_selected_category_ui(category_id: str):
  status, *_ = reject_selected_category(category_id)
  return (status,) + scrape_outputs(status)


def rename_selected_category_ui(category_id: str, new_name: str):
  status, *_ = rename_selected_category(category_id, new_name)
  return (status,) + scrape_outputs(status)


def merge_selected_categories_ui(source_id: str, target_id: str):
  status, *_ = merge_selected_categories(source_id, target_id)
  return (status,) + scrape_outputs(status)


with gr.Blocks(title="SortIG Personal Multimodal RAG") as demo:
  gr.Markdown("# SortIG Personal Multimodal RAG")
  gr.Markdown(
    "Attach to your existing Chrome session, scrape Instagram Saved, generate structured summaries, "
    "classify from those summaries, and search across native media embeddings."
  )

  with gr.Tabs():
    with gr.TabItem("Scrape"):
      backlog_status = gr.Markdown(value=backlog_status_text())
      summarize_all_status = gr.Markdown(value=summary_worker_status_text())
      embed_all_status = gr.Markdown(value=embed_worker_status_text())
      max_items = gr.Number(label="Max items (optional)", precision=0, value=None)
      media_batch_size = gr.Number(label="Media embedding batch size", precision=0, value=GEMINI_MEDIA_BATCH_SIZE)
      delay_seconds = gr.Number(label="Delay between Gemini calls (seconds)", precision=2, value=GEMINI_REQUEST_DELAY_SECONDS)
      with gr.Row():
        scrape_btn = gr.Button("Scrape Saved")
        summarize_all_btn = gr.Button("Summarize All", variant="primary")
        embed_all_btn = gr.Button("Embed All Summaries")
        full_pipeline_btn = gr.Button("Run Full Pipeline", variant="primary")
      scrape_log = gr.Textbox(label="Pipeline Log", lines=14)
      scrape_library = gr.Dataframe(headers=LIBRARY_HEADERS, label="Library Snapshot", value=library_rows())
      scrape_categories = gr.Dataframe(headers=CATEGORY_HEADERS, label="Category Snapshot", value=category_rows())
      scrape_candidates = gr.Dataframe(headers=CANDIDATE_HEADERS, label="Candidate Assignments", value=candidate_rows())

    with gr.TabItem("Library"):
      library_table = gr.Dataframe(headers=LIBRARY_HEADERS, label="Saved Items", value=library_rows())
      item_selector = gr.Dropdown(label="Select Item", choices=item_choices())
      item_summary = gr.Textbox(label="Summary", lines=8)
      item_summary_json = gr.JSON(label="Structured Summary")
      item_preview = gr.File(label="Local Media Preview")
      item_metadata = gr.Textbox(label="Item Details", lines=8)

    with gr.TabItem("Categories"):
      categories_table = gr.Dataframe(headers=CATEGORY_HEADERS, label="Proposed / Approved Categories", value=category_rows())
      rebuild_categories_btn = gr.Button("Rebuild Categories")
      category_selector = gr.Dropdown(label="Category", choices=category_choices())
      rename_input = gr.Textbox(label="Rename Category")
      merge_target = gr.Dropdown(label="Merge Into", choices=category_choices())
      category_status = gr.Markdown()
      category_samples = gr.Textbox(label="Sample Items", lines=10)
      with gr.Row():
        approve_btn = gr.Button("Approve", variant="primary")
        approve_all_btn = gr.Button("Approve All")
        reject_btn = gr.Button("Reject")
        rename_btn = gr.Button("Rename")
        merge_btn = gr.Button("Merge")

    with gr.TabItem("Search"):
      question = gr.Textbox(label="Question", lines=2, placeholder="What travel planning reels have I saved?")
      top_k = gr.Slider(minimum=1, maximum=20, value=5, step=1, label="Results")
      source_filter = gr.Radio(choices=["All", "Text", "Image", "Video"], value="All", label="Filter by modality")
      search_btn = gr.Button("Search", variant="primary")
      answer_output = gr.Markdown(label="Answer")
      sources_output = gr.Markdown(label="Sources")
      video_preview = gr.Video(label="Top Video Match")
      image_gallery = gr.Gallery(label="Matched Images", columns=2)

  if HAS_GRADIO_TIMER:
    auto_refresh = gr.Timer(value=15.0, active=True)

  scrape_btn.click(
    run_scrape_ui,
    inputs=[max_items, media_batch_size, delay_seconds],
    outputs=[
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  full_pipeline_btn.click(
    run_full_pipeline_ui,
    inputs=[max_items, media_batch_size, delay_seconds],
    outputs=[
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  summarize_all_btn.click(
    start_summarize_all_ui,
    outputs=[
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  embed_all_btn.click(
    start_embed_all_ui,
    outputs=[
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  rebuild_categories_btn.click(
    rebuild_categories_ui,
    outputs=[
      category_status,
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  item_selector.change(item_details, inputs=[item_selector], outputs=[item_summary, item_summary_json, item_preview, item_metadata])
  category_selector.change(category_sample_items, inputs=[category_selector], outputs=[category_samples])
  approve_btn.click(
    approve_selected_category_ui,
    inputs=[category_selector],
    outputs=[
      category_status,
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  approve_all_btn.click(
    approve_all_categories_ui,
    outputs=[
      category_status,
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  reject_btn.click(
    reject_selected_category_ui,
    inputs=[category_selector],
    outputs=[
      category_status,
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  rename_btn.click(
    rename_selected_category_ui,
    inputs=[category_selector, rename_input],
    outputs=[
      category_status,
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  merge_btn.click(
    merge_selected_categories_ui,
    inputs=[category_selector, merge_target],
    outputs=[
      category_status,
      scrape_log,
      backlog_status,
      summarize_all_status,
      embed_all_status,
      scrape_library,
      library_table,
      scrape_categories,
      categories_table,
      scrape_candidates,
      item_selector,
      category_selector,
      merge_target,
    ],
  )
  search_btn.click(
    search,
    inputs=[question, top_k, source_filter],
    outputs=[answer_output, sources_output, video_preview, image_gallery],
  )
  question.submit(
    search,
    inputs=[question, top_k, source_filter],
    outputs=[answer_output, sources_output, video_preview, image_gallery],
  )
  if HAS_GRADIO_TIMER:
    auto_refresh.tick(
      periodic_refresh_ui,
      inputs=[scrape_log, item_selector, category_selector, category_status],
      outputs=[
        scrape_log,
        backlog_status,
        summarize_all_status,
        embed_all_status,
        scrape_library,
        library_table,
        scrape_categories,
        categories_table,
        scrape_candidates,
        item_selector,
        category_selector,
        merge_target,
        item_summary,
        item_summary_json,
        item_preview,
        item_metadata,
        category_samples,
        category_status,
      ],
    )


if __name__ == "__main__":
  demo.launch()
