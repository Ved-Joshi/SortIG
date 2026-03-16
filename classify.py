"""Summary-first category generation and assignment."""

from __future__ import annotations

import json
import math
import re
import time
from collections import Counter
from typing import Dict, List, Tuple

from google import genai
from google.genai import types
from tenacity import RetryError

from config import GEMINI_API_KEY, GEMINI_EMBED_BATCH_SIZE, LLM_MODEL
from ingest import (
  embed_text,
  embed_texts,
  fetch_categories,
  fetch_item_category_candidates,
  fetch_items,
  supabase_client,
  update_category,
  upsert_category,
)


STOPWORDS = {
  "about",
  "after",
  "all",
  "and",
  "are",
  "for",
  "from",
  "how",
  "ideas",
  "instagram",
  "just",
  "like",
  "more",
  "reel",
  "saved",
  "that",
  "the",
  "this",
  "tips",
  "video",
  "with",
}
MIN_CATEGORY_COUNT = 5
MAX_CATEGORY_COUNT = 10


def retry_delay_seconds_from_error(error: Exception) -> float | None:
  text = str(error)
  patterns = [
    r"retry in ([0-9]+(?:\.[0-9]+)?)s",
    r"'retryDelay': '([0-9]+)s'",
    r'"retryDelay": "([0-9]+)s"',
  ]
  for pattern in patterns:
    match = re.search(pattern, text, flags=re.IGNORECASE)
    if match:
      try:
        return float(match.group(1))
      except ValueError:
        continue
  return None


def is_quota_error(error: Exception) -> bool:
  text = str(error).lower()
  return "resource_exhausted" in text or "quota exceeded" in text or "429" in text


def resilient_embed_texts(texts: List[str], task_type: str = "RETRIEVAL_DOCUMENT", max_wait_cycles: int = 3) -> List[List[float]]:
  attempts = 0
  while True:
    try:
      return embed_texts(texts, task_type=task_type)
    except RetryError as error:
      cause = error.__cause__ or error
      if not is_quota_error(cause):
        raise RuntimeError(str(cause)) from cause
      delay = retry_delay_seconds_from_error(cause) or 60.0
      attempts += 1
      if attempts > max_wait_cycles:
        raise RuntimeError(
          f"Gemini embedding quota is exhausted. Wait about {int(delay)} seconds and retry classification."
        ) from cause
      time.sleep(delay + 1.0)
    except Exception as error:
      if not is_quota_error(error):
        raise
      delay = retry_delay_seconds_from_error(error) or 60.0
      attempts += 1
      if attempts > max_wait_cycles:
        raise RuntimeError(
          f"Gemini embedding quota is exhausted. Wait about {int(delay)} seconds and retry classification."
        ) from error
      time.sleep(delay + 1.0)


def resilient_embed_text(text: str, task_type: str = "RETRIEVAL_DOCUMENT", max_wait_cycles: int = 3) -> List[float]:
  attempts = 0
  while True:
    try:
      return embed_text(text, task_type=task_type)
    except RetryError as error:
      cause = error.__cause__ or error
      if not is_quota_error(cause):
        raise RuntimeError(str(cause)) from cause
      delay = retry_delay_seconds_from_error(cause) or 60.0
      attempts += 1
      if attempts > max_wait_cycles:
        raise RuntimeError(
          f"Gemini embedding quota is exhausted. Wait about {int(delay)} seconds and retry classification."
        ) from cause
      time.sleep(delay + 1.0)
    except Exception as error:
      if not is_quota_error(error):
        raise
      delay = retry_delay_seconds_from_error(error) or 60.0
      attempts += 1
      if attempts > max_wait_cycles:
        raise RuntimeError(
          f"Gemini embedding quota is exhausted. Wait about {int(delay)} seconds and retry classification."
        ) from error
      time.sleep(delay + 1.0)


def cosine_similarity(left: List[float] | List[str] | str, right: List[float] | List[str] | str) -> float:
  left_values = numeric_embedding(left)
  right_values = numeric_embedding(right)
  dot = sum(a * b for a, b in zip(left_values, right_values))
  left_norm = math.sqrt(sum(a * a for a in left_values))
  right_norm = math.sqrt(sum(b * b for b in right_values))
  if left_norm == 0 or right_norm == 0:
    return 0.0
  return dot / (left_norm * right_norm)


def numeric_embedding(values: List[float] | List[str] | str) -> List[float]:
  if isinstance(values, str):
    stripped = values.strip()
    if not stripped:
      return []
    try:
      parsed = json.loads(stripped)
    except json.JSONDecodeError:
      parsed = [part.strip() for part in stripped.strip("[]").split(",") if part.strip()]
    return [float(value) for value in parsed]
  return [float(value) for value in values]


def average_embedding(items: List[Dict]) -> List[float]:
  if not items:
    return []
  first = numeric_embedding(items[0]["summary_embedding"])
  length = len(first)
  totals = [0.0] * length
  for item in items:
    for index, value in enumerate(numeric_embedding(item["summary_embedding"])):
      totals[index] += value
  return [value / len(items) for value in totals]


def summary_embedding_for_item(item: Dict) -> List[float]:
  summary_text = item.get("summary_text") or ""
  return resilient_embed_text(summary_text)


def ensure_summary_embeddings(items: List[Dict], batch_size: int = GEMINI_EMBED_BATCH_SIZE) -> List[Dict]:
  updated_items: List[Dict] = []
  missing: List[Dict] = []
  for item in items:
    if item.get("summary_embedding"):
      updated_items.append(item)
    elif item.get("summary_text"):
      missing.append(item)

  for start in range(0, len(missing), batch_size):
    batch = missing[start : start + batch_size]
    embeddings = resilient_embed_texts([item["summary_text"] for item in batch])
    for item, embedding in zip(batch, embeddings):
      supabase_client().table("items").update({"summary_embedding": embedding}).eq("id", item["id"]).execute()
      refreshed = dict(item)
      refreshed["summary_embedding"] = embedding
      updated_items.append(refreshed)
  return updated_items


def embed_pending_summary_embeddings(batch_size: int = GEMINI_EMBED_BATCH_SIZE) -> Dict[str, int]:
  items = [
    item
    for item in fetch_items()
    if item.get("summary_status") == "ready" and item.get("summary_text") and not item.get("summary_embedding")
  ]
  if not items:
    return {"processed": 0, "remaining": 0}

  batch = items[:batch_size]
  embeddings = resilient_embed_texts([item["summary_text"] for item in batch])
  for item, embedding in zip(batch, embeddings):
    supabase_client().table("items").update({"summary_embedding": embedding}).eq("id", item["id"]).execute()

  remaining = max(0, len(items) - len(batch))
  return {"processed": len(batch), "remaining": remaining}


def cluster_items(items: List[Dict], threshold: float = 0.72) -> List[List[Dict]]:
  clusters: List[List[Dict]] = []
  for item in items:
    item_embedding = numeric_embedding(item["summary_embedding"])
    placed = False
    for cluster in clusters:
      centroid = numeric_embedding(cluster[0]["summary_embedding"])
      if cosine_similarity(item_embedding, centroid) >= threshold:
        cluster.append(item)
        placed = True
        break
    if not placed:
      clusters.append([item])
  return [cluster for cluster in clusters if len(cluster) >= 2]


def target_category_count(item_count: int) -> int:
  if item_count <= 0:
    return 0
  if item_count < MIN_CATEGORY_COUNT:
    return item_count
  return min(MAX_CATEGORY_COUNT, max(MIN_CATEGORY_COUNT, item_count // 30))


def assign_to_nearest_centroid(items: List[Dict], centroids: List[List[float]]) -> List[List[Dict]]:
  clusters = [[] for _ in centroids]
  for item in items:
    item_embedding = numeric_embedding(item["summary_embedding"])
    best_index = max(range(len(centroids)), key=lambda idx: cosine_similarity(item_embedding, centroids[idx]))
    clusters[best_index].append(item)
  for index, cluster in enumerate(clusters):
    if cluster:
      continue
    donor_index = max(range(len(clusters)), key=lambda idx: len(clusters[idx]))
    if clusters[donor_index]:
      clusters[index].append(clusters[donor_index].pop())
  return clusters


def semantic_bucket_items(items: List[Dict], target_count: int, iterations: int = 4) -> List[List[Dict]]:
  if not items:
    return []
  target = min(max(1, target_count), len(items))
  seeds = [items[0]]
  remaining = items[1:]
  while len(seeds) < target and remaining:
    next_item = max(
      remaining,
      key=lambda candidate: min(
        1.0 - cosine_similarity(numeric_embedding(candidate["summary_embedding"]), numeric_embedding(seed["summary_embedding"]))
        for seed in seeds
      ),
    )
    seeds.append(next_item)
    remaining = [item for item in remaining if item["id"] != next_item["id"]]

  centroids = [numeric_embedding(seed["summary_embedding"]) for seed in seeds]
  clusters: List[List[Dict]] = []
  for _ in range(iterations):
    clusters = assign_to_nearest_centroid(items, centroids)
    centroids = [average_embedding(cluster) for cluster in clusters]
  return [cluster for cluster in clusters if cluster]


def normalized_clusters(items: List[Dict]) -> List[List[Dict]]:
  if not items:
    return []
  target = target_category_count(len(items))
  initial = cluster_items(items)
  clustered_ids = {item["id"] for cluster in initial for item in cluster}
  leftovers = [item for item in items if item["id"] not in clustered_ids]
  if len(initial) < min(MIN_CATEGORY_COUNT, len(items)):
    return semantic_bucket_items(items, target)
  if len(initial) > target:
    ranked = sorted(initial, key=len, reverse=True)
    selected = ranked[:target]
    leftovers = [item for cluster in ranked[target:] for item in cluster] + leftovers
    centroids = [average_embedding(cluster) for cluster in selected]
    for item in leftovers:
      best_index = max(range(len(centroids)), key=lambda idx: cosine_similarity(item["summary_embedding"], centroids[idx]))
      selected[best_index].append(item)
      centroids[best_index] = average_embedding(selected[best_index])
    return selected
  selected = [list(cluster) for cluster in initial]
  if leftovers:
    centroids = [average_embedding(cluster) for cluster in selected]
    for item in leftovers:
      best_index = max(range(len(centroids)), key=lambda idx: cosine_similarity(item["summary_embedding"], centroids[idx]))
      selected[best_index].append(item)
      centroids[best_index] = average_embedding(selected[best_index])
  return selected


def local_category_from_cluster(cluster: List[Dict]) -> Dict:
  counter: Counter[str] = Counter()
  for item in cluster:
    text = " ".join(
      part for part in [item.get("summary_text", ""), item.get("summary_json", {}).get("primary_topic", "")]
      if part
    )
    tokens = [
      token
      for token in re.findall(r"[a-zA-Z][a-zA-Z0-9_-]+", text.lower())
      if len(token) >= 3 and token not in STOPWORDS
    ]
    counter.update(tokens)

  keywords = [token for token, _ in counter.most_common(6)] or ["general"]
  name = " ".join(word.capitalize() for word in keywords[:2])
  description = f"Generated from {len(cluster)} similar saved items about {', '.join(keywords[:3])}."
  return {
    "name": name or "General",
    "description": description,
    "keywords": keywords,
    "confidence": min(0.9, 0.45 + len(cluster) * 0.08),
  }


def gemini_client() -> genai.Client:
  if not GEMINI_API_KEY:
    raise RuntimeError("GEMINI_API_KEY is required for Gemini category generation.")
  return genai.Client(api_key=GEMINI_API_KEY)


def parse_json_response(text: str) -> Dict:
  raw = text.strip()
  if raw.startswith("```"):
    raw = re.sub(r"^```(?:json)?", "", raw).strip()
    raw = raw[:-3].strip() if raw.endswith("```") else raw
  return json.loads(raw)


def gemini_categories_for_clusters(clusters: List[List[Dict]]) -> List[Dict]:
  cluster_payload = [
    {
      "cluster_id": f"cluster-{index + 1}",
      "sample_item_ids": [item["id"] for item in cluster[:6]],
      "summaries": [item["summary_text"] for item in cluster[:4]],
    }
    for index, cluster in enumerate(clusters)
  ]
  response = gemini_client().models.generate_content(
    model=LLM_MODEL,
    contents=types.Content(
      parts=[
        types.Part.from_text(
          text=(
            "You are grouping saved Instagram content into useful evergreen categories. "
            "Return JSON only as {\"categories\": [{\"cluster_id\": \"cluster-1\", \"name\": \"...\", "
            "\"description\": \"...\", \"confidence\": 0.0, \"keywords\": [\"...\"]}]}"
          )
        ),
        types.Part.from_text(text=json.dumps(cluster_payload, indent=2)),
      ]
    ),
    config=types.GenerateContentConfig(response_mime_type="application/json"),
  )
  payload = parse_json_response(getattr(response, "text", "") or "")
  return payload.get("categories", [])


def proposed_categories_from_clusters(clusters: List[List[Dict]]) -> List[Tuple[List[Dict], Dict]]:
  if GEMINI_API_KEY:
    try:
      gemini_categories = gemini_categories_for_clusters(clusters)
      by_cluster_id = {entry["cluster_id"]: entry for entry in gemini_categories}
      output: List[Tuple[List[Dict], Dict]] = []
      for index, cluster in enumerate(clusters):
        cluster_id = f"cluster-{index + 1}"
        category = by_cluster_id.get(cluster_id) or local_category_from_cluster(cluster)
        output.append((cluster, category))
      return output
    except Exception:
      pass
  return [(cluster, local_category_from_cluster(cluster)) for cluster in clusters]


def classify_items(
  summary_embed_batch_size: int = GEMINI_EMBED_BATCH_SIZE,
  use_gemini_category_naming: bool = False,
) -> Dict:
  items = [
    item
    for item in fetch_items()
    if item.get("summary_status") == "ready" and item.get("summary_text")
  ]
  items = ensure_summary_embeddings(items, batch_size=summary_embed_batch_size)

  existing_proposed = fetch_categories(status="proposed")
  for category in existing_proposed:
    supabase_client().table("categories").delete().eq("id", category["id"]).execute()

  item_ids = [item["id"] for item in items]
  for start in range(0, len(item_ids), 100):
    chunk = item_ids[start : start + 100]
    supabase_client().table("item_category_candidates").delete().in_("item_id", chunk).execute()

  clusters = normalized_clusters(items)
  created_categories: List[Dict] = []
  assignments = 0
  candidate_payloads: List[Dict] = []

  category_inputs = (
    proposed_categories_from_clusters(clusters)
    if use_gemini_category_naming
    else [(cluster, local_category_from_cluster(cluster)) for cluster in clusters]
  )

  for cluster, category_seed in category_inputs:
    category_embedding = average_embedding(cluster)
    category_row = upsert_category(
      {
        "name": category_seed["name"],
        "description": category_seed["description"],
        "status": "proposed",
        "summary_embedding": category_embedding,
        "metadata": {
          "keywords": category_seed.get("keywords", []),
          "confidence": category_seed.get("confidence", 0.6),
          "sample_item_ids": [item["id"] for item in cluster[:8]],
        },
      }
    )
    created_categories.append(category_row)
    for item in cluster:
      score = cosine_similarity(item["summary_embedding"], category_embedding)
      rationale = {
        "summary_text": item["summary_text"],
        "category_keywords": category_seed.get("keywords", []),
      }
      candidate_payloads.append(
        {
          "item_id": item["id"],
          "category_id": category_row["id"],
          "score": score,
          "rationale": rationale,
        }
      )
      assignments += 1

  for start in range(0, len(candidate_payloads), 200):
    chunk = candidate_payloads[start : start + 200]
    if chunk:
      supabase_client().table("item_category_candidates").upsert(chunk).execute()

  return {
    "cluster_count": len(clusters),
    "category_count": len(created_categories),
    "assignment_count": assignments,
  }


def approve_category(category_id: str) -> Dict:
  return update_category(category_id, {"status": "approved"})


def reject_category(category_id: str) -> Dict:
  return update_category(category_id, {"status": "rejected"})


def rename_category(category_id: str, new_name: str) -> Dict:
  current = [category for category in fetch_categories() if category["id"] == category_id]
  if not current:
    raise RuntimeError("Category not found.")
  category = current[0]
  return update_category(
    category_id,
    {
      "name": new_name.strip(),
      "summary_embedding": resilient_embed_text(f"{new_name.strip()}. {category.get('description', '')}"),
    },
  )


def merge_categories(source_category_id: str, target_category_id: str) -> Dict:
  if source_category_id == target_category_id:
    raise RuntimeError("Source and target categories must be different.")

  candidates = fetch_item_category_candidates()
  for candidate in candidates:
    if candidate["category_id"] == source_category_id:
      supabase_client().table("item_category_candidates").upsert(
        {
          "item_id": candidate["item_id"],
          "category_id": target_category_id,
          "score": candidate["score"],
          "rationale": candidate.get("rationale", {}),
        }
      ).execute()
  supabase_client().table("item_category_candidates").delete().eq("category_id", source_category_id).execute()
  supabase_client().table("items").update({"approved_category_id": target_category_id}).eq(
    "approved_category_id",
    source_category_id,
  ).execute()
  supabase_client().table("categories").delete().eq("id", source_category_id).execute()
  return {"merged_into": target_category_id}
