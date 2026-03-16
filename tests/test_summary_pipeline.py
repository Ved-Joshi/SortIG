from __future__ import annotations

import unittest
from unittest.mock import patch

import classify
import ingest
import instagram_scraper
import summarizer


class SummaryPipelineTests(unittest.TestCase):
  def test_video_without_media_does_not_fallback_to_text(self):
    item = {
      "media_type": "reel",
      "media_download_status": "pending",
      "caption_text": "caption",
      "visible_text": "visible",
      "hashtags": ["#tag"],
    }

    result = summarizer.summarize_item(item)

    self.assertEqual(result.status, "needs_retry")
    self.assertIsNone(result.summary_json)
    self.assertNotEqual(result.strategy, "text_only")

  @patch("summarizer.direct_video_file_summary")
  @patch("summarizer.direct_video_inline_summary")
  @patch("summarizer.media_evidence")
  def test_short_video_prefers_inline_summary(self, media_evidence_mock, inline_mock, file_mock):
    media_evidence_mock.return_value = {
      "kind": "video",
      "usable": True,
      "path": "/tmp/video.mp4",
      "duration_seconds": 42,
    }
    inline_mock.return_value = summarizer.SummaryResult(
      status="ready",
      strategy="direct_video_inline",
      summary_text="summary",
      summary_json={"summary": "summary", "summary_source": "direct_video"},
    )

    result = summarizer.summarize_item({"media_type": "reel"})

    self.assertEqual(result.status, "ready")
    self.assertEqual(result.strategy, "direct_video_inline")
    file_mock.assert_not_called()

  @patch("summarizer.direct_video_file_summary")
  @patch("summarizer.direct_video_inline_summary")
  @patch("summarizer.media_evidence")
  def test_short_video_falls_back_to_file_strategy(self, media_evidence_mock, inline_mock, file_mock):
    media_evidence_mock.return_value = {
      "kind": "video",
      "usable": True,
      "path": "/tmp/video.mp4",
      "duration_seconds": 42,
    }
    inline_mock.return_value = summarizer.SummaryResult(
      status="needs_retry",
      strategy="direct_video_inline",
      error_code="inline_failed",
      error_message="inline failed",
      retryable=True,
    )
    file_mock.return_value = summarizer.SummaryResult(
      status="ready",
      strategy="direct_video_file",
      summary_text="summary",
      summary_json={"summary": "summary", "summary_source": "direct_video"},
    )

    result = summarizer.summarize_item({"media_type": "reel"})

    self.assertEqual(result.status, "ready")
    self.assertEqual(result.strategy, "direct_video_file")

  @patch("summarizer.chunked_video_summary")
  @patch("summarizer.media_evidence")
  def test_long_video_uses_chunked_summary(self, media_evidence_mock, chunked_mock):
    media_evidence_mock.return_value = {
      "kind": "video",
      "usable": True,
      "path": "/tmp/video.mp4",
      "duration_seconds": summarizer.VIDEO_MAX_SECONDS + 1,
    }
    chunked_mock.return_value = summarizer.SummaryResult(
      status="ready",
      strategy="chunked_video_inline",
      summary_text="summary",
      summary_json={"summary": "summary", "summary_source": "chunked_video"},
    )

    result = summarizer.summarize_item({"media_type": "video"})

    self.assertEqual(result.status, "ready")
    self.assertEqual(result.strategy, "chunked_video_inline")

  @patch("ingest.fetch_media_document_item_ids")
  @patch("ingest.fetch_items")
  def test_backlog_counts_use_summary_status(self, fetch_items_mock, fetch_media_mock):
    fetch_media_mock.return_value = {"done-item"}
    fetch_items_mock.return_value = [
      {"id": "done-item", "summary_status": "ready", "summary_text": "ok", "summary_embedding": [1.0]},
      {"id": "retry-item", "summary_status": "needs_retry", "summary_text": None, "summary_embedding": None},
      {"id": "failed-item", "summary_status": "failed", "summary_text": None, "summary_embedding": None},
    ]

    counts = ingest.backlog_counts()

    self.assertEqual(counts["pending_media"], 2)
    self.assertEqual(counts["pending_summaries"], 1)
    self.assertEqual(counts["ready_summaries"], 1)
    self.assertEqual(counts["failed_summaries"], 1)
    self.assertEqual(counts["pending_summary_embeddings"], 0)

  @patch("classify.fetch_items")
  @patch("classify.ensure_summary_embeddings")
  @patch("classify.fetch_categories")
  def test_classify_items_only_uses_ready_summaries(self, fetch_categories_mock, ensure_mock, fetch_items_mock):
    fetch_categories_mock.return_value = []
    fetch_items_mock.return_value = [
      {"id": "ready", "summary_status": "ready", "summary_text": "real summary"},
      {"id": "pending", "summary_status": "needs_retry", "summary_text": None},
      {"id": "text", "summary_status": "pending", "summary_text": "should not classify"},
    ]

    captured = {}

    def fake_ensure(items, batch_size):
      captured["ids"] = [item["id"] for item in items]
      return []

    ensure_mock.side_effect = fake_ensure

    result = classify.classify_items()

    self.assertEqual(captured["ids"], ["ready"])
    self.assertEqual(result["cluster_count"], 0)
    self.assertEqual(result["category_count"], 0)
    self.assertEqual(result["assignment_count"], 0)

  @patch("classify.supabase_client")
  @patch("classify.resilient_embed_texts")
  @patch("classify.fetch_items")
  def test_embed_pending_summary_embeddings_only_processes_ready_missing_items(
    self,
    fetch_items_mock,
    embed_texts_mock,
    supabase_client_mock,
  ):
    fetch_items_mock.return_value = [
      {"id": "ready-missing-1", "summary_status": "ready", "summary_text": "summary 1", "summary_embedding": None},
      {"id": "ready-present", "summary_status": "ready", "summary_text": "summary 2", "summary_embedding": [1.0]},
      {"id": "pending", "summary_status": "pending", "summary_text": "summary 3", "summary_embedding": None},
      {"id": "ready-missing-2", "summary_status": "ready", "summary_text": "summary 4", "summary_embedding": None},
    ]
    embed_texts_mock.return_value = [[0.1, 0.2], [0.3, 0.4]]

    update_mock = supabase_client_mock.return_value.table.return_value.update.return_value
    eq_mock = update_mock.eq

    result = classify.embed_pending_summary_embeddings(batch_size=2)

    self.assertEqual(result, {"processed": 2, "remaining": 0})
    embed_texts_mock.assert_called_once_with(["summary 1", "summary 4"])
    self.assertEqual(eq_mock.call_count, 2)

  def test_normalized_clusters_produces_target_category_count(self):
    items = []
    for index in range(30):
      embedding = [0.0] * 6
      embedding[index % 6] = 1.0
      embedding[(index + 1) % 6] = 0.5
      items.append(
        {
          "id": f"item-{index}",
          "summary_embedding": embedding,
          "summary_text": f"summary {index}",
          "summary_json": {"primary_topic": f"topic {index % 6}"},
        }
      )

    clusters = classify.normalized_clusters(items)

    self.assertGreaterEqual(len(clusters), 5)
    self.assertLessEqual(len(clusters), 10)
    self.assertEqual(sum(len(cluster) for cluster in clusters), len(items))

  def test_normalized_clusters_assigns_singletons_into_existing_clusters(self):
    items = []
    for index in range(12):
      embedding = [0.0] * 4
      embedding[index % 4] = 1.0
      items.append(
        {
          "id": f"item-{index}",
          "summary_embedding": embedding,
          "summary_text": f"summary {index}",
          "summary_json": {"primary_topic": f"topic {index % 4}"},
        }
      )
    for index in range(5):
      items.append(
        {
          "id": f"singleton-{index}",
          "summary_embedding": [0.01 * (index + 1), 0.02, 0.03, 0.04],
          "summary_text": f"singleton summary {index}",
          "summary_json": {"primary_topic": f"singleton {index}"},
        }
      )

    clusters = classify.normalized_clusters(items)

    self.assertEqual(sum(len(cluster) for cluster in clusters), len(items))

  def test_filter_new_raw_items_stops_after_existing_streak(self):
    raw_items = [
      {"canonical_url": f"https://www.instagram.com/reel/{code}/"}
      for code in ["A1", "A2", "A3", "A4", "A5", "NEW1", "NEW2"]
    ]

    filtered = instagram_scraper.filter_new_raw_items(
      raw_items,
      known_shortcodes={"A1", "A2", "A3", "A4", "A5"},
      stop_after_existing_streak=5,
    )

    self.assertEqual(filtered, [])

  def test_filter_new_raw_items_keeps_new_until_existing_streak_hits(self):
    raw_items = [
      {"canonical_url": f"https://www.instagram.com/reel/{code}/"}
      for code in ["OLD1", "NEW1", "OLD2", "OLD3", "OLD4", "OLD5", "OLD6", "NEW2"]
    ]

    filtered = instagram_scraper.filter_new_raw_items(
      raw_items,
      known_shortcodes={"OLD1", "OLD2", "OLD3", "OLD4", "OLD5", "OLD6"},
      stop_after_existing_streak=5,
    )

    self.assertEqual([entry["canonical_url"] for entry in filtered], ["https://www.instagram.com/reel/NEW1/"])


if __name__ == "__main__":
  unittest.main()
