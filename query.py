"""Semantic query engine for SortIG multimodal RAG."""

from __future__ import annotations

from typing import Dict, List, Optional, Tuple

from google import genai

from config import GEMINI_API_KEY, LLM_MODEL
from ingest import embed_text, query_categories, query_items_by_summary, query_media_documents


def gemini_client() -> genai.Client:
  if not GEMINI_API_KEY:
    raise RuntimeError("GEMINI_API_KEY is required for Gemini answer generation.")
  return genai.Client(api_key=GEMINI_API_KEY)


def answer_from_context(question: str, context: str) -> str:
  if not GEMINI_API_KEY:
    return context.split("\n\n")[0] if context else "No relevant documents found."
  client = gemini_client()
  response = client.models.generate_content(
    model=LLM_MODEL,
    contents=(
      "You are a helpful assistant answering questions based on a multimodal Instagram knowledge base.\n\n"
      f"Context:\n{context}\n\nQuestion: {question}\n\n"
      "Answer clearly and reference the most relevant item summaries and supporting media matches."
    ),
  )
  return getattr(response, "text", "") or "No answer generated."


def build_context(
  media_matches: List[Dict],
  item_matches: List[Dict],
  category_matches: List[Dict],
) -> str:
  parts: List[str] = []
  for item in item_matches[:5]:
    label = f"[ITEM] {item.get('instagram_shortcode') or item.get('id')} -- {item.get('similarity', 0):.3f}"
    parts.append(f"{label}\n{item.get('summary_text', '')}")
  for category in category_matches[:5]:
    label = f"[CATEGORY] {category.get('name')} -- {category.get('similarity', 0):.3f}"
    parts.append(f"{label}\n{category.get('description', '')}")
  for media in media_matches[:5]:
    label = f"[{media.get('source_type', 'MEDIA').upper()}] {media.get('source_file')} -- {media.get('similarity', 0):.3f}"
    if media.get("chunk_index") is not None:
      label += f" (chunk {media['chunk_index']})"
    parts.append(f"{label}\n{media.get('content', '')}")
  return "\n\n---\n\n".join(parts)


def query_rag(
  question: str,
  top_k: int = 5,
  source_type: Optional[str] = None,
  include_category_matches: bool = True,
) -> Tuple[str, Dict]:
  query_embedding = embed_text(question, task_type="RETRIEVAL_QUERY")
  media_matches = query_media_documents(query_embedding, match_count=top_k, filter_source_type=source_type)
  item_matches = query_items_by_summary(query_embedding, match_count=max(top_k, 8))
  category_matches = query_categories(query_embedding, match_count=6) if include_category_matches else []

  if not media_matches and not item_matches and not category_matches:
    return "No relevant items were found.", {
      "media_matches": [],
      "item_matches": [],
      "category_matches": [],
    }

  context = build_context(media_matches, item_matches, category_matches)
  answer = answer_from_context(question, context)
  return answer, {
    "media_matches": media_matches,
    "item_matches": item_matches,
    "category_matches": category_matches,
    "context": context,
  }


if __name__ == "__main__":
  import sys

  prompt = " ".join(sys.argv[1:]) if len(sys.argv) > 1 else "What topics are in my saved Instagram collection?"
  answer, payload = query_rag(prompt)
  print(answer)
  print(payload["context"])
