"""Structured summary generation for scraped Instagram items."""

from __future__ import annotations

import json
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional

from google import genai
from google.genai import types
from tenacity import retry, stop_after_attempt, wait_fixed

from config import GEMINI_API_KEY, GEMINI_REQUEST_DELAY_SECONDS, GEMINI_SUMMARY_BATCH_SIZE, LLM_MODEL, VIDEO_MAX_SECONDS
from ingest import (
  fetch_items,
  fetch_items_pending_summary,
  mark_summary_failed,
  mark_summary_pending,
  mark_summary_ready,
  mark_summary_running,
  media_file_mime,
)
from video_chunker import chunk_video, get_duration


SUMMARY_SCHEMA_EXAMPLE = {
  "title": "short label",
  "summary": "A concrete 2-4 sentence description of what the reel/post is actually showing, arguing, or teaching, including the sequence of ideas and the main takeaway.",
  "content_type": "recipe",
  "primary_topic": "meal prep",
  "subtopics": ["high protein lunches", "batch cooking"],
  "actionable_takeaways": ["Use lean protein and pre-portion lunches for the week"],
  "entities": ["chicken", "rice", "vegetables"],
  "confidence": 0.82,
  "summary_source": "direct_video",
  "generation_path": "direct_video_inline",
  "chunk_count": 0,
  "chunk_summaries": [],
}

CHUNK_SUMMARY_SCHEMA_EXAMPLE = {
  "segment_index": 0,
  "segment_summary": "This chunk opens by framing a budget meal-prep workflow, then demonstrates each prep step in order and explains why each step matters.",
  "topics": ["meal prep", "budget cooking"],
  "entities": ["rice", "chicken", "containers"],
  "actionable_takeaways": ["Batch prep protein first", "Portion meals into labeled containers"],
}


@dataclass
class SummaryFailure(Exception):
  error_code: str
  error_message: str
  retryable: bool
  strategy: str
  input_metadata: Dict

  def __str__(self) -> str:
    return f"{self.error_code}: {self.error_message}"


@dataclass
class SummaryResult:
  status: str
  strategy: str
  summary_text: Optional[str] = None
  summary_json: Optional[Dict] = None
  error_code: Optional[str] = None
  error_message: Optional[str] = None
  retryable: bool = False
  input_metadata: Optional[Dict] = None


def is_video_item(item: Dict) -> bool:
  return item.get("media_type") in {"reel", "video"}


def parse_json_response(text: str) -> Dict:
  raw = text.strip()
  if raw.startswith("```"):
    raw = re.sub(r"^```(?:json)?", "", raw).strip()
    raw = raw[:-3].strip() if raw.endswith("```") else raw
  return json.loads(raw)


def normalize_summary_json(payload: Dict, *, summary_source: str, generation_path: str) -> Dict:
  normalized = {
    "title": str(payload.get("title", "")).strip(),
    "summary": str(payload.get("summary", "")).strip(),
    "content_type": str(payload.get("content_type", "other")).strip() or "other",
    "primary_topic": str(payload.get("primary_topic", "")).strip(),
    "subtopics": [str(entry).strip() for entry in payload.get("subtopics", []) if str(entry).strip()],
    "actionable_takeaways": [
      str(entry).strip() for entry in payload.get("actionable_takeaways", []) if str(entry).strip()
    ],
    "entities": [str(entry).strip() for entry in payload.get("entities", []) if str(entry).strip()],
    "confidence": max(0.0, min(1.0, float(payload.get("confidence", 0.0)))),
    "summary_source": summary_source,
    "generation_path": generation_path,
    "chunk_count": int(payload.get("chunk_count", 0) or 0),
    "chunk_summaries": payload.get("chunk_summaries", []) if isinstance(payload.get("chunk_summaries", []), list) else [],
  }
  if not normalized["summary"]:
    raise ValueError("Summary JSON response did not include a summary.")
  return normalized


def normalize_chunk_summary_json(payload: Dict, segment_index: int) -> Dict:
  summary = str(payload.get("segment_summary", "")).strip()
  if not summary:
    raise ValueError("Chunk summary did not include segment_summary.")
  return {
    "segment_index": segment_index,
    "segment_summary": summary,
    "topics": [str(entry).strip() for entry in payload.get("topics", []) if str(entry).strip()],
    "entities": [str(entry).strip() for entry in payload.get("entities", []) if str(entry).strip()],
    "actionable_takeaways": [
      str(entry).strip() for entry in payload.get("actionable_takeaways", []) if str(entry).strip()
    ],
  }


def gemini_client() -> genai.Client:
  if not GEMINI_API_KEY:
    raise RuntimeError("GEMINI_API_KEY must be set before generating Gemini summaries.")
  return genai.Client(api_key=GEMINI_API_KEY)


def item_context(item: Dict) -> Dict:
  return {
    "canonical_url": item.get("canonical_url"),
    "media_type": item.get("media_type"),
    "creator_handle": item.get("creator_handle"),
    "caption_text": item.get("caption_text"),
    "visible_text": item.get("visible_text"),
    "hashtags": item.get("hashtags", []),
    "schema_example": SUMMARY_SCHEMA_EXAMPLE,
  }


def base_summary_prompt() -> str:
  return (
    "Create a structured summary for this Instagram saved item. "
    "Return JSON only with keys: title, summary, content_type, primary_topic, "
    "subtopics, actionable_takeaways, entities, confidence. "
    "Write the summary as a concrete, descriptive 2-4 sentence explanation of what the content is actually about. "
    "Prefer specifics over generic phrasing. Include the core claim, sequence, or demonstration shown in the content, "
    "plus the most useful takeaway for someone who saved it. Avoid vague wording like 'this video talks about' or "
    "'the creator discusses' unless that wording is unavoidable."
  )


def media_evidence(item: Dict) -> Dict:
  local_media_path = item.get("local_media_path")
  if local_media_path:
    path = Path(local_media_path)
    if not path.exists():
      return {
        "kind": "missing_media",
        "usable": False,
        "failure_reason": f"Local media file not found: {local_media_path}",
      }
    if is_video_item(item):
      try:
        duration = get_duration(local_media_path)
      except Exception as error:
        return {
          "kind": "video",
          "usable": False,
          "failure_reason": f"Could not inspect video duration: {error}",
        }
      return {
        "kind": "video",
        "usable": True,
        "path": local_media_path,
        "duration_seconds": duration,
        "too_long_for_inline": duration > VIDEO_MAX_SECONDS,
      }
    return {
      "kind": "image",
      "usable": True,
      "path": local_media_path,
      "duration_seconds": None,
      "too_long_for_inline": False,
    }

  local_thumb_path = item.get("local_thumb_path")
  if local_thumb_path:
    path = Path(local_thumb_path)
    if not path.exists():
      return {
        "kind": "thumbnail",
        "usable": False,
        "failure_reason": f"Thumbnail file not found: {local_thumb_path}",
      }
    return {
      "kind": "thumbnail",
      "usable": True,
      "path": local_thumb_path,
      "duration_seconds": None,
      "too_long_for_inline": False,
    }

  return {
    "kind": "none",
    "usable": False,
    "failure_reason": "No local media or thumbnail is available.",
  }


def content_with_context(item: Dict, parts: List[types.Part]) -> types.Content:
  return types.Content(
    parts=[
      types.Part.from_text(text=base_summary_prompt()),
      types.Part.from_text(text=json.dumps(item_context(item), indent=2)),
      *parts,
    ]
  )


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def generate_json_with_parts(parts: List[types.Part], item: Dict) -> Dict:
  client = gemini_client()
  response = client.models.generate_content(
    model=LLM_MODEL,
    contents=content_with_context(item, parts),
    config=types.GenerateContentConfig(response_mime_type="application/json"),
  )
  return parse_json_response(getattr(response, "text", "") or "")


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def generate_json_with_uploaded_file(file_path: str, item: Dict) -> tuple[Dict, Dict]:
  client = gemini_client()
  uploaded = client.files.upload(file=file_path)
  try:
    response = client.models.generate_content(
      model=LLM_MODEL,
      contents=[
        base_summary_prompt(),
        json.dumps(item_context(item), indent=2),
        uploaded,
      ],
      config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    return parse_json_response(getattr(response, "text", "") or ""), {
      "uploaded_file_name": getattr(uploaded, "name", ""),
      "uploaded_mime_type": getattr(uploaded, "mime_type", ""),
    }
  finally:
    uploaded_name = getattr(uploaded, "name", None)
    if uploaded_name:
      try:
        client.files.delete(name=uploaded_name)
      except Exception:
        pass


def summary_success(summary_text: str, summary_json: Dict, strategy: str, input_metadata: Dict) -> SummaryResult:
  return SummaryResult(
    status="ready",
    strategy=strategy,
    summary_text=summary_text,
    summary_json=summary_json,
    input_metadata=input_metadata,
  )


def failure_result(error: SummaryFailure) -> SummaryResult:
  return SummaryResult(
    status="needs_retry" if error.retryable else "failed",
    strategy=error.strategy,
    error_code=error.error_code,
    error_message=error.error_message,
    retryable=error.retryable,
    input_metadata=error.input_metadata,
  )


def text_only_summary(item: Dict) -> SummaryResult:
  try:
    payload = generate_json_with_parts([], item)
  except Exception as error:
    return failure_result(
      SummaryFailure(
        error_code="text_only_generation_failed",
        error_message=str(error),
        retryable=True,
        strategy="text_only",
        input_metadata={"mode": "text_only"},
      )
    )
  normalized = normalize_summary_json(payload, summary_source="text_only", generation_path="text_only")
  return summary_success(
    normalized["summary"],
    normalized,
    strategy="text_only",
    input_metadata={"mode": "text_only"},
  )


def image_summary(item: Dict, path: str, strategy: str, summary_source: str) -> SummaryResult:
  try:
    with open(path, "rb") as media_file:
      payload = generate_json_with_parts(
        [types.Part.from_bytes(data=media_file.read(), mime_type=media_file_mime(path))],
        item,
      )
  except Exception as error:
    return failure_result(
      SummaryFailure(
        error_code="image_generation_failed",
        error_message=str(error),
        retryable=True,
        strategy=strategy,
        input_metadata={"path": path},
      )
    )
  normalized = normalize_summary_json(payload, summary_source=summary_source, generation_path=strategy)
  return summary_success(
    normalized["summary"],
    normalized,
    strategy=strategy,
    input_metadata={"path": path},
  )


def direct_video_inline_summary(item: Dict, path: str, duration_seconds: float) -> SummaryResult:
  try:
    with open(path, "rb") as media_file:
      payload = generate_json_with_parts(
        [types.Part.from_bytes(data=media_file.read(), mime_type="video/mp4")],
        item,
      )
  except Exception as error:
    return failure_result(
      SummaryFailure(
        error_code="direct_video_inline_failed",
        error_message=str(error),
        retryable=True,
        strategy="direct_video_inline",
        input_metadata={"path": path, "duration_seconds": duration_seconds},
      )
    )
  normalized = normalize_summary_json(payload, summary_source="direct_video", generation_path="direct_video_inline")
  return summary_success(
    normalized["summary"],
    normalized,
    strategy="direct_video_inline",
    input_metadata={"path": path, "duration_seconds": duration_seconds},
  )


def direct_video_file_summary(item: Dict, path: str, duration_seconds: float) -> SummaryResult:
  try:
    payload, upload_metadata = generate_json_with_uploaded_file(path, item)
  except Exception as error:
    return failure_result(
      SummaryFailure(
        error_code="direct_video_file_failed",
        error_message=str(error),
        retryable=True,
        strategy="direct_video_file",
        input_metadata={"path": path, "duration_seconds": duration_seconds},
      )
    )
  input_metadata = {"path": path, "duration_seconds": duration_seconds, **upload_metadata}
  normalized = normalize_summary_json(payload, summary_source="direct_video", generation_path="direct_video_file")
  return summary_success(
    normalized["summary"],
    normalized,
    strategy="direct_video_file",
    input_metadata=input_metadata,
  )


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def summarize_video_chunk_inline(chunk_path: str, item: Dict, segment_index: int, total_segments: int) -> Dict:
  client = gemini_client()
  with open(chunk_path, "rb") as media_file:
    payload = media_file.read()
  response = client.models.generate_content(
    model=LLM_MODEL,
    contents=types.Content(
      parts=[
        types.Part.from_text(
          text=(
            "You are summarizing one chunk from a longer Instagram reel. Return JSON only with keys: "
            "segment_index, segment_summary, topics, entities, actionable_takeaways. "
            f"This is chunk {segment_index + 1} of {total_segments}. "
            "Write a detailed 2-3 sentence chunk summary that captures what happens in this segment in order, "
            "including concrete techniques, examples, claims, or instructions shown."
          )
        ),
        types.Part.from_text(text=json.dumps(item_context(item), indent=2)),
        types.Part.from_bytes(data=payload, mime_type="video/mp4"),
      ]
    ),
    config=types.GenerateContentConfig(response_mime_type="application/json"),
  )
  return normalize_chunk_summary_json(parse_json_response(getattr(response, "text", "") or ""), segment_index)


@retry(stop=stop_after_attempt(3), wait=wait_fixed(2))
def summarize_video_chunk_file(chunk_path: str, item: Dict, segment_index: int, total_segments: int) -> tuple[Dict, Dict]:
  client = gemini_client()
  uploaded = client.files.upload(file=chunk_path)
  try:
    response = client.models.generate_content(
      model=LLM_MODEL,
      contents=[
        (
          "You are summarizing one chunk from a longer Instagram reel. Return JSON only with keys: "
          "segment_index, segment_summary, topics, entities, actionable_takeaways. "
          f"This is chunk {segment_index + 1} of {total_segments}. "
          "Write a detailed 2-3 sentence chunk summary that captures what happens in this segment in order, "
          "including concrete techniques, examples, claims, or instructions shown."
        ),
        json.dumps(item_context(item), indent=2),
        uploaded,
      ],
      config=types.GenerateContentConfig(response_mime_type="application/json"),
    )
    summary = normalize_chunk_summary_json(parse_json_response(getattr(response, "text", "") or ""), segment_index)
    return summary, {
      "uploaded_file_name": getattr(uploaded, "name", ""),
      "uploaded_mime_type": getattr(uploaded, "mime_type", ""),
    }
  finally:
    uploaded_name = getattr(uploaded, "name", None)
    if uploaded_name:
      try:
        client.files.delete(name=uploaded_name)
      except Exception:
        pass


def summarize_chunk(chunk_path: str, item: Dict, segment_index: int, total_segments: int) -> tuple[Dict, str, Dict]:
  try:
    return summarize_video_chunk_inline(chunk_path, item, segment_index, total_segments), "chunked_video_inline", {}
  except Exception as inline_error:
    try:
      summary, upload_metadata = summarize_video_chunk_file(chunk_path, item, segment_index, total_segments)
      return summary, "chunked_video_file", upload_metadata
    except Exception as file_error:
      raise SummaryFailure(
        error_code="chunk_summary_failed",
        error_message=f"inline={inline_error}; file={file_error}",
        retryable=True,
        strategy="chunked_video_file",
        input_metadata={"chunk_path": chunk_path, "segment_index": segment_index},
      )


def synthesize_chunked_summary(item: Dict, chunk_summaries: List[Dict]) -> Dict:
  client = gemini_client()
  response = client.models.generate_content(
    model=LLM_MODEL,
    contents=types.Content(
      parts=[
        types.Part.from_text(text=base_summary_prompt()),
        types.Part.from_text(text=json.dumps(item_context(item), indent=2)),
        types.Part.from_text(
          text=json.dumps(
            {
              "chunk_summaries": chunk_summaries,
              "instruction": (
                "Use the chunk summaries as primary evidence for the reel's flow and content. "
                "Use caption_text, visible_text, and hashtags as supporting context only. "
                "The final summary should be richer and more complete than any single chunk summary. "
                "It should explain the overall arc of the reel, the main points made, and the clearest practical takeaway."
              ),
            },
            indent=2,
          )
        ),
      ]
    ),
    config=types.GenerateContentConfig(response_mime_type="application/json"),
  )
  return parse_json_response(getattr(response, "text", "") or "")


def chunked_video_summary(item: Dict, local_media_path: str, duration_seconds: float) -> SummaryResult:
  try:
    chunk_paths = chunk_video(local_media_path)
  except Exception as error:
    return failure_result(
      SummaryFailure(
        error_code="video_chunking_failed",
        error_message=str(error),
        retryable=True,
        strategy="chunked_video_inline",
        input_metadata={"path": local_media_path, "duration_seconds": duration_seconds},
      )
    )
  if not chunk_paths:
    return failure_result(
      SummaryFailure(
        error_code="video_chunking_failed",
        error_message="No chunk files were produced for long-video summarization.",
        retryable=True,
        strategy="chunked_video_inline",
        input_metadata={"path": local_media_path, "duration_seconds": duration_seconds},
      )
    )

  chunk_summaries: List[Dict] = []
  used_strategy = "chunked_video_inline"
  upload_metadata: List[Dict] = []
  for index, chunk_path in enumerate(chunk_paths):
    try:
      chunk_summary, chunk_strategy, chunk_upload_metadata = summarize_chunk(
        chunk_path,
        item,
        index,
        len(chunk_paths),
      )
    except SummaryFailure as error:
      return failure_result(error)
    chunk_summaries.append(chunk_summary)
    if chunk_strategy == "chunked_video_file":
      used_strategy = "chunked_video_file"
      upload_metadata.append({"segment_index": index, **chunk_upload_metadata})
    if GEMINI_REQUEST_DELAY_SECONDS > 0 and index < len(chunk_paths) - 1:
      time.sleep(GEMINI_REQUEST_DELAY_SECONDS)

  try:
    payload = synthesize_chunked_summary(item, chunk_summaries)
  except Exception as error:
    return failure_result(
      SummaryFailure(
        error_code="chunked_video_synthesis_failed",
        error_message=str(error),
        retryable=True,
        strategy=used_strategy,
        input_metadata={
          "path": local_media_path,
          "duration_seconds": duration_seconds,
          "chunk_count": len(chunk_summaries),
          "upload_metadata": upload_metadata,
        },
      )
    )

  normalized = normalize_summary_json(payload, summary_source="chunked_video", generation_path=used_strategy)
  normalized["chunk_summaries"] = chunk_summaries
  normalized["chunk_count"] = len(chunk_summaries)
  return summary_success(
    normalized["summary"],
    normalized,
    strategy=used_strategy,
    input_metadata={
      "path": local_media_path,
      "duration_seconds": duration_seconds,
      "chunk_count": len(chunk_summaries),
      "upload_metadata": upload_metadata,
    },
  )


def summarize_item(item: Dict) -> SummaryResult:
  if not GEMINI_API_KEY:
    return failure_result(
      SummaryFailure(
        error_code="missing_gemini_api_key",
        error_message="GEMINI_API_KEY must be set before generating summaries.",
        retryable=False,
        strategy="text_only",
        input_metadata={},
      )
    )

  evidence = media_evidence(item)
  if is_video_item(item):
    if not evidence.get("usable") or evidence.get("kind") != "video":
      retryable = item.get("media_download_status") != "failed"
      return failure_result(
        SummaryFailure(
          error_code="video_media_unavailable",
          error_message=evidence.get("failure_reason", "Video media is unavailable."),
          retryable=retryable,
          strategy="direct_video_inline",
          input_metadata=evidence,
        )
      )
    path = evidence["path"]
    duration_seconds = float(evidence["duration_seconds"])
    if duration_seconds > VIDEO_MAX_SECONDS:
      return chunked_video_summary(item, path, duration_seconds)

    inline_result = direct_video_inline_summary(item, path, duration_seconds)
    if inline_result.status == "ready":
      return inline_result
    return direct_video_file_summary(item, path, duration_seconds)

  if evidence.get("usable") and evidence.get("kind") == "image":
    return image_summary(item, evidence["path"], strategy="image_inline", summary_source="image")
  if evidence.get("usable") and evidence.get("kind") == "thumbnail":
    return image_summary(item, evidence["path"], strategy="thumbnail_inline", summary_source="thumbnail")
  return text_only_summary(item)


def summary_eligibility(item: Dict) -> tuple[bool, str]:
  if is_video_item(item):
    path = item.get("local_media_path")
    if path and Path(path).exists():
      return True, ""
    status = item.get("media_download_status") or "pending"
    if status == "pending":
      return False, "Video summary is blocked until the reel video is downloaded locally."
    return False, "Video summary is blocked because no valid local video file is available."
  return True, ""


def initial_summary_strategy(item: Dict) -> str:
  evidence = media_evidence(item)
  if is_video_item(item):
    if evidence.get("kind") == "video" and evidence.get("usable"):
      if float(evidence.get("duration_seconds") or 0) > VIDEO_MAX_SECONDS:
        return "chunked_video_inline"
      return "direct_video_inline"
    return "direct_video_inline"
  if evidence.get("kind") == "image":
    return "image_inline"
  if evidence.get("kind") == "thumbnail":
    return "thumbnail_inline"
  return "text_only"


def summarize_items(
  item_ids: List[str] | None = None,
  limit: int | None = GEMINI_SUMMARY_BATCH_SIZE,
  pending_only: bool = True,
  delay_seconds: float = GEMINI_REQUEST_DELAY_SECONDS,
) -> List[Dict]:
  if pending_only:
    items = fetch_items_pending_summary(limit=limit, item_ids=item_ids, include_retryable=True)
  else:
    items = fetch_items()
    if item_ids:
      item_id_set = set(item_ids)
      items = [item for item in items if item["id"] in item_id_set]
    if limit:
      items = items[:limit]
  updated: List[Dict] = []
  for index, item in enumerate(items):
    eligible, reason = summary_eligibility(item)
    if not eligible:
      mark_summary_pending(item["id"], error_message=reason, error_code="media_not_ready")
      updated.append(
        {
          "id": item["id"],
          "instagram_shortcode": item.get("instagram_shortcode"),
          "summary_text": None,
          "summary_json": None,
          "summary_status": "pending",
          "summary_strategy": None,
          "summary_error": reason,
          "summary_error_code": "media_not_ready",
        }
      )
      continue
    running_strategy = initial_summary_strategy(item)
    mark_summary_running(item["id"], running_strategy, {"initial_strategy": running_strategy})

    try:
      result = summarize_item(item)
    except Exception as error:
      result = failure_result(
        SummaryFailure(
          error_code="unexpected_summary_exception",
          error_message=str(error),
          retryable=True,
          strategy=running_strategy,
          input_metadata={"initial_strategy": running_strategy},
        )
      )
    if result.status == "ready" and result.summary_text and result.summary_json:
      mark_summary_ready(
        item["id"],
        result.summary_text,
        result.summary_json,
        strategy=result.strategy,
        input_metadata=result.input_metadata or {},
      )
      updated.append(
        {
          "id": item["id"],
          "instagram_shortcode": item.get("instagram_shortcode"),
          "summary_text": result.summary_text,
          "summary_json": result.summary_json,
          "summary_status": "ready",
          "summary_strategy": result.strategy,
        }
      )
    else:
      mark_summary_failed(
        item["id"],
        error_code=result.error_code or "summary_failed",
        error_message=result.error_message or "Summary generation failed.",
        retryable=result.retryable,
        strategy=result.strategy,
        input_metadata=result.input_metadata or {},
      )
      updated.append(
        {
          "id": item["id"],
          "instagram_shortcode": item.get("instagram_shortcode"),
          "summary_text": None,
          "summary_json": None,
          "summary_status": result.status,
          "summary_strategy": result.strategy,
          "summary_error": result.error_message,
          "summary_error_code": result.error_code,
        }
      )
    if delay_seconds > 0 and index < len(items) - 1:
      time.sleep(delay_seconds)
  return updated
