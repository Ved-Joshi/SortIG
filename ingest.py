"""Supabase persistence and Gemini embedding helpers for SortIG."""

from __future__ import annotations

import json
import time
from datetime import datetime, timedelta, timezone
from functools import lru_cache
from pathlib import Path
from typing import Dict, Iterable, List, Optional

from google import genai
from google.genai import types
from supabase import Client, create_client
from tenacity import retry, stop_after_attempt, wait_fixed

from config import (
  EMBEDDING_DIM,
  EMBEDDING_MODEL,
  GEMINI_API_KEY,
  GEMINI_EMBED_BATCH_SIZE,
  GEMINI_MEDIA_BATCH_SIZE,
  GEMINI_REQUEST_DELAY_SECONDS,
  SUPABASE_KEY,
  SUPABASE_URL,
  VIDEO_MAX_SECONDS,
)
from video_chunker import chunk_video, extract_thumbnail, get_duration


def _as_json_safe(value):
  if value is None:
    return None
  if isinstance(value, (dict, list, str, int, float, bool)):
    return value
  return json.loads(json.dumps(value))


@lru_cache(maxsize=1)
def gemini_client() -> genai.Client:
  if not GEMINI_API_KEY:
    raise RuntimeError("GEMINI_API_KEY must be set before calling Gemini APIs.")
  return genai.Client(api_key=GEMINI_API_KEY)


@lru_cache(maxsize=1)
def supabase_client() -> Client:
  if not SUPABASE_URL or not SUPABASE_KEY:
    raise RuntimeError("SUPABASE_URL and SUPABASE_KEY must be set before calling Supabase.")
  return create_client(SUPABASE_URL, SUPABASE_KEY)


def media_file_mime(path: str) -> str:
  lower = path.lower()
  if lower.endswith(".png"):
    return "image/png"
  if lower.endswith(".jpg") or lower.endswith(".jpeg"):
    return "image/jpeg"
  if lower.endswith(".webp"):
    return "image/webp"
  return "video/mp4"


def is_video_item(item: Dict) -> bool:
  return item.get("media_type") in {"reel", "video"}


def build_text_support_content(item: Dict) -> str:
  parts = [
    item.get("caption_text"),
    item.get("visible_text"),
    item.get("creator_handle"),
    " ".join(item.get("hashtags", [])),
  ]
  return " ".join(part for part in parts if part).strip()


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def embed_text(text: str, task_type: str = "RETRIEVAL_DOCUMENT") -> List[float]:
  result = gemini_client().models.embed_content(
    model=EMBEDDING_MODEL,
    contents=[text],
    config=types.EmbedContentConfig(
      task_type=task_type,
      output_dimensionality=EMBEDDING_DIM,
    ),
  )
  return result.embeddings[0].values


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def embed_texts(texts: List[str], task_type: str = "RETRIEVAL_DOCUMENT") -> List[List[float]]:
  if not texts:
    return []
  result = gemini_client().models.embed_content(
    model=EMBEDDING_MODEL,
    contents=texts,
    config=types.EmbedContentConfig(
      task_type=task_type,
      output_dimensionality=EMBEDDING_DIM,
    ),
  )
  return [entry.values for entry in result.embeddings]


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def embed_image(image_path: str) -> List[float]:
  with open(image_path, "rb") as file:
    payload = file.read()
  result = gemini_client().models.embed_content(
    model=EMBEDDING_MODEL,
    contents=types.Content(parts=[types.Part.from_bytes(data=payload, mime_type=media_file_mime(image_path))]),
    config=types.EmbedContentConfig(output_dimensionality=EMBEDDING_DIM),
  )
  return result.embeddings[0].values


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def embed_video(video_path: str) -> List[float]:
  with open(video_path, "rb") as file:
    payload = file.read()
  result = gemini_client().models.embed_content(
    model=EMBEDDING_MODEL,
    contents=types.Content(parts=[types.Part.from_bytes(data=payload, mime_type="video/mp4")]),
    config=types.EmbedContentConfig(output_dimensionality=EMBEDDING_DIM),
  )
  return result.embeddings[0].values


def upsert_item(item: Dict) -> Dict:
  payload = {
    "instagram_shortcode": item["instagram_shortcode"],
    "canonical_url": item["canonical_url"],
    "media_type": item["media_type"],
    "creator_handle": item.get("creator_handle"),
    "caption_text": item.get("caption_text"),
    "visible_text": item.get("visible_text"),
    "hashtags": item.get("hashtags", []),
    "local_media_path": item.get("local_media_path"),
    "local_thumb_path": item.get("local_thumb_path"),
    "media_download_status": item.get("media_download_status", "pending"),
    "metadata": _as_json_safe(item.get("metadata", {})),
  }
  for optional_key in ["summary_status", "summary_attempts", "summary_input_metadata"]:
    if optional_key in item:
      payload[optional_key] = _as_json_safe(item.get(optional_key))
  response = (
    supabase_client()
    .table("items")
    .upsert(payload, on_conflict="instagram_shortcode")
    .execute()
  )
  if response.data:
    return response.data[0]
  fetched = (
    supabase_client()
    .table("items")
    .select("*")
    .eq("instagram_shortcode", item["instagram_shortcode"])
    .limit(1)
    .execute()
  )
  if not fetched.data:
    raise RuntimeError(f"Could not fetch inserted item {item['instagram_shortcode']}")
  return fetched.data[0]


def replace_media_documents(item_id: str, documents: List[Dict]) -> None:
  supabase_client().table("media_documents").delete().eq("item_id", item_id).execute()
  if documents:
    supabase_client().table("media_documents").insert(documents).execute()


def ingest_item_documents(item_row: Dict) -> List[Dict]:
  item_id = item_row["id"]
  documents: List[Dict] = []
  text_support = build_text_support_content(item_row)
  if text_support:
    documents.append(
      {
        "item_id": item_id,
        "content": text_support,
        "embedding": embed_text(text_support),
        "source_type": "text",
        "source_file": item_row["instagram_shortcode"],
        "chunk_index": None,
        "modality_role": "text_support",
        "metadata": {
          "canonical_url": item_row["canonical_url"],
        },
      }
    )

  local_media_path = item_row.get("local_media_path")
  if local_media_path and Path(local_media_path).exists():
    if is_video_item(item_row):
      try:
        duration = get_duration(local_media_path)
      except Exception as error:
        metadata = dict(item_row.get("metadata") or {})
        metadata["media_ingest_error"] = str(error)
        supabase_client().table("items").update({"metadata": _as_json_safe(metadata)}).eq("id", item_id).execute()
        replace_media_documents(item_id, documents)
        return documents
      if duration <= VIDEO_MAX_SECONDS:
        documents.append(
          {
            "item_id": item_id,
            "content": f"Native Instagram video media for {item_row['instagram_shortcode']}",
            "embedding": embed_video(local_media_path),
            "source_type": "video",
            "source_file": Path(local_media_path).name,
            "chunk_index": None,
            "modality_role": "native_media",
            "metadata": {"duration_seconds": duration},
          }
        )
      else:
        chunk_paths = chunk_video(local_media_path)
        thumb_path = extract_thumbnail(local_media_path)
        supabase_client().table("items").update({"local_thumb_path": thumb_path}).eq("id", item_id).execute()
        for index, chunk_path in enumerate(chunk_paths):
          documents.append(
            {
              "item_id": item_id,
              "content": f"Video chunk {index} for {item_row['instagram_shortcode']}",
              "embedding": embed_video(chunk_path),
              "source_type": "video",
              "source_file": Path(chunk_path).name,
              "chunk_index": index,
              "modality_role": "native_media",
              "metadata": {"source_video": Path(local_media_path).name},
            }
          )
    else:
      documents.append(
        {
          "item_id": item_id,
          "content": f"Native Instagram media for {item_row['instagram_shortcode']}",
          "embedding": embed_image(local_media_path),
          "source_type": "image",
          "source_file": Path(local_media_path).name,
          "chunk_index": None,
          "modality_role": "native_media",
          "metadata": {},
        }
      )

  local_thumb_path = item_row.get("local_thumb_path")
  if local_thumb_path and Path(local_thumb_path).exists():
    documents.append(
      {
        "item_id": item_id,
        "content": f"Thumbnail for {item_row['instagram_shortcode']}",
        "embedding": embed_image(local_thumb_path),
        "source_type": "image",
        "source_file": Path(local_thumb_path).name,
        "chunk_index": None,
        "modality_role": "thumbnail",
        "metadata": {},
      }
    )

  replace_media_documents(item_id, documents)
  return documents


def ingest_scraped_items(items: Iterable[Dict]) -> List[Dict]:
  return upsert_scraped_items(items)


def upsert_scraped_items(items: Iterable[Dict]) -> List[Dict]:
  stored: List[Dict] = []
  for item in items:
    row = upsert_item(item)
    stored.append(row)
  return stored


def fetch_media_document_item_ids() -> set[str]:
  response = supabase_client().table("media_documents").select("item_id").execute()
  return {entry["item_id"] for entry in (response.data or []) if entry.get("item_id")}


def fetch_items_pending_media_ingest(limit: Optional[int] = None, item_ids: Optional[List[str]] = None) -> List[Dict]:
  items = fetch_items()
  if item_ids:
    item_id_set = set(item_ids)
    items = [item for item in items if item["id"] in item_id_set]
  completed_ids = fetch_media_document_item_ids()
  pending = [item for item in items if item["id"] not in completed_ids]
  return pending[:limit] if limit else pending


def _now_iso() -> str:
  return datetime.now(timezone.utc).isoformat()


def _retry_delay_for_attempts(attempts: int) -> timedelta:
  if attempts <= 0:
    return timedelta(seconds=0)
  if attempts == 1:
    return timedelta(seconds=30)
  if attempts == 2:
    return timedelta(minutes=5)
  return timedelta(minutes=30)


def _retry_due(item: Dict) -> bool:
  status = item.get("summary_status") or "pending"
  if status == "pending":
    return True
  if status != "needs_retry":
    return False
  attempts = int(item.get("summary_attempts") or 0)
  last_attempt = item.get("summary_last_attempted_at")
  if not last_attempt:
    return True
  try:
    last_dt = datetime.fromisoformat(str(last_attempt).replace("Z", "+00:00"))
  except ValueError:
    return True
  return datetime.now(timezone.utc) >= last_dt + _retry_delay_for_attempts(attempts)


def process_media_ingest_batch(
  limit: int = GEMINI_MEDIA_BATCH_SIZE,
  delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS,
  item_ids: Optional[List[str]] = None,
) -> Dict:
  pending = fetch_items_pending_media_ingest(limit=limit, item_ids=item_ids)
  processed = 0
  for index, item in enumerate(pending):
    ingest_item_documents(item)
    processed += 1
    if delay_seconds > 0 and index < len(pending) - 1:
      time.sleep(delay_seconds)

  remaining = len(fetch_items_pending_media_ingest(item_ids=item_ids))
  return {
    "processed": processed,
    "remaining": remaining,
  }


def backlog_counts() -> Dict[str, int]:
  items = fetch_items()
  media_done = fetch_media_document_item_ids()
  summary_embedding_ready = 0
  for item in items:
    if item.get("summary_embedding"):
      summary_embedding_ready += 1
  return {
    "total_items": len(items),
    "pending_media": len([item for item in items if item["id"] not in media_done]),
    "pending_summaries": len(
      [
        item
        for item in items
        if (item.get("summary_status") or "pending") in {"pending", "needs_retry", "running"}
      ]
    ),
    "ready_summaries": len(
      [
        item
        for item in items
        if (item.get("summary_status") == "ready") and item.get("summary_text")
      ]
    ),
    "failed_summaries": len(
      [item for item in items if (item.get("summary_status") or "") in {"failed", "impossible"}]
    ),
    "pending_summary_embeddings": len(
      [
        item
        for item in items
        if item.get("summary_status") == "ready" and item.get("summary_text") and not item.get("summary_embedding")
      ]
    ),
  }


def fetch_items() -> List[Dict]:
  response = (
    supabase_client()
    .table("items")
    .select("*")
    .order("updated_at", desc=True)
    .execute()
  )
  return response.data or []


def fetch_item(item_id: str) -> Dict:
  response = supabase_client().table("items").select("*").eq("id", item_id).limit(1).execute()
  if not response.data:
    raise RuntimeError(f"Item {item_id} not found")
  return response.data[0]


def mark_summary_running(item_id: str, strategy: str, input_metadata: Optional[Dict] = None) -> None:
  item = fetch_item(item_id)
  attempts = int(item.get("summary_attempts") or 0) + 1
  payload = {
    "summary_status": "running",
    "summary_strategy": strategy,
    "summary_attempts": attempts,
    "summary_error": None,
    "summary_error_code": None,
    "summary_last_attempted_at": _now_iso(),
    "summary_input_metadata": _as_json_safe(input_metadata or {}),
    "classification_status": "pending",
  }
  supabase_client().table("items").update(payload).eq("id", item_id).execute()


def mark_summary_failed(
  item_id: str,
  error_code: str,
  error_message: str,
  retryable: bool,
  strategy: str,
  input_metadata: Optional[Dict] = None,
) -> None:
  payload = {
    "summary_status": "needs_retry" if retryable else "failed",
    "summary_strategy": strategy,
    "summary_error": error_message,
    "summary_error_code": error_code,
    "summary_last_attempted_at": _now_iso(),
    "summary_input_metadata": _as_json_safe(input_metadata or {}),
    "classification_status": "pending",
  }
  supabase_client().table("items").update(payload).eq("id", item_id).execute()


def mark_summary_pending(item_id: str, error_message: str | None = None, error_code: str | None = None) -> None:
  payload = {
    "summary_status": "pending",
    "summary_strategy": None,
    "summary_error": error_message,
    "summary_error_code": error_code,
    "classification_status": "pending",
  }
  supabase_client().table("items").update(payload).eq("id", item_id).execute()


def mark_summary_ready(
  item_id: str,
  summary_text: str,
  summary_json: Dict,
  strategy: str,
  input_metadata: Optional[Dict] = None,
  summary_embedding: Optional[List[float]] = None,
) -> None:
  payload = {
    "summary_text": summary_text,
    "summary_json": _as_json_safe(summary_json),
    "summary_status": "ready",
    "summary_strategy": strategy,
    "summary_error": None,
    "summary_error_code": None,
    "summary_completed_at": _now_iso(),
    "summary_input_metadata": _as_json_safe(input_metadata or {}),
    "classification_status": "summary_ready",
  }
  if summary_embedding is not None:
    payload["summary_embedding"] = summary_embedding
  supabase_client().table("items").update(payload).eq("id", item_id).execute()


def update_item_summary(item_id: str, summary_text: str, summary_json: Dict, summary_embedding: Optional[List[float]] = None) -> None:
  strategy = (
    summary_json.get("generation_path")
    or summary_json.get("summary_source")
    or "text_only"
  )
  mark_summary_ready(
    item_id,
    summary_text,
    summary_json,
    strategy=strategy,
    input_metadata={"legacy_update": True},
    summary_embedding=summary_embedding,
  )


def fetch_items_pending_summary(
  limit: Optional[int] = None,
  item_ids: Optional[List[str]] = None,
  include_retryable: bool = True,
) -> List[Dict]:
  items = fetch_items()
  if item_ids:
    item_id_set = set(item_ids)
    items = [item for item in items if item["id"] in item_id_set]
  pending: List[Dict] = []
  for item in items:
    status = item.get("summary_status") or ("ready" if item.get("summary_text") else "pending")
    if status == "pending":
      pending.append(item)
    elif include_retryable and status == "needs_retry" and _retry_due(item):
      pending.append(item)
  return pending[:limit] if limit else pending


def fetch_items_failed_summary(limit: Optional[int] = None, retryable_only: bool = True) -> List[Dict]:
  items = fetch_items()
  results: List[Dict] = []
  for item in items:
    status = item.get("summary_status") or "pending"
    if retryable_only and status == "needs_retry":
      results.append(item)
    elif not retryable_only and status in {"needs_retry", "failed", "impossible"}:
      results.append(item)
  return results[:limit] if limit else results


def clear_item_category_candidates(item_id: str) -> None:
  supabase_client().table("item_category_candidates").delete().eq("item_id", item_id).execute()


def fetch_categories(status: Optional[str] = None) -> List[Dict]:
  query = supabase_client().table("categories").select("*").order("created_at", desc=True)
  if status:
    query = query.eq("status", status)
  response = query.execute()
  return response.data or []


def upsert_category(category: Dict) -> Dict:
  payload = {
    "name": category["name"],
    "description": category.get("description"),
    "status": category.get("status", "proposed"),
    "summary_embedding": category.get("summary_embedding"),
    "metadata": _as_json_safe(category.get("metadata", {})),
  }
  response = supabase_client().table("categories").insert(payload).execute()
  if not response.data:
    raise RuntimeError("Category insert failed")
  return response.data[0]


def update_category(category_id: str, patch: Dict) -> Dict:
  response = supabase_client().table("categories").update(_as_json_safe(patch)).eq("id", category_id).execute()
  if response.data:
    return response.data[0]
  refreshed = supabase_client().table("categories").select("*").eq("id", category_id).limit(1).execute()
  if not refreshed.data:
    raise RuntimeError(f"Category {category_id} not found after update")
  return refreshed.data[0]


def set_item_category_candidates(item_id: str, candidates: List[Dict]) -> None:
  clear_item_category_candidates(item_id)
  if candidates:
    payload = [
      {
        "item_id": item_id,
        "category_id": candidate["category_id"],
        "score": candidate["score"],
        "rationale": _as_json_safe(candidate.get("rationale", {})),
      }
      for candidate in candidates
    ]
    supabase_client().table("item_category_candidates").insert(payload).execute()


def fetch_item_category_candidates() -> List[Dict]:
  response = (
    supabase_client()
    .table("item_category_candidates")
    .select("item_id, category_id, score, rationale")
    .execute()
  )
  return response.data or []


def approve_item_category(item_id: str, category_id: str) -> None:
  supabase_client().table("items").update(
    {
      "approved_category_id": category_id,
      "classification_status": "approved",
    }
  ).eq("id", item_id).execute()


def query_media_documents(query_embedding: List[float], match_count: int = 5, filter_source_type: Optional[str] = None) -> List[Dict]:
  params = {
    "query_embedding": query_embedding,
    "match_count": match_count,
    "filter_source_type": filter_source_type,
  }
  response = supabase_client().rpc("match_media_documents", params).execute()
  return response.data or []


def query_items_by_summary(query_embedding: List[float], match_count: int = 20) -> List[Dict]:
  response = supabase_client().rpc(
    "match_items_by_summary",
    {
      "query_embedding": query_embedding,
      "match_count": match_count,
    },
  ).execute()
  return response.data or []


def query_categories(query_embedding: List[float], match_count: int = 10) -> List[Dict]:
  response = supabase_client().rpc(
    "match_categories",
    {
      "query_embedding": query_embedding,
      "match_count": match_count,
    },
  ).execute()
  return response.data or []
