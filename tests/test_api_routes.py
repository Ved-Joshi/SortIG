from __future__ import annotations

import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from api.main import app


class ApiRouteTests(unittest.TestCase):
  def setUp(self):
    self.client = TestClient(app)

  @patch("api.services.workflows.ensure_worker_thread")
  def test_health(self, _ensure_worker_thread):
    response = self.client.get("/health")
    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.json(), {"ok": True})

  @patch("api.routers.status.overview_payload")
  def test_overview_endpoint(self, overview_payload_mock):
    overview_payload_mock.return_value = {
      "backlog": {
        "totalItems": 1,
        "pendingMedia": 0,
        "pendingSummaries": 0,
        "readySummaries": 1,
        "failedSummaries": 0,
        "pendingSummaryEmbeddings": 0,
      },
      "summarizeWorker": {"enabled": False, "state": "idle", "processedBatches": 0, "processedItems": 0, "lastMessage": "Idle."},
      "embedWorker": {"enabled": False, "state": "idle", "processedBatches": 0, "processedItems": 0, "lastMessage": "Idle."},
      "events": [],
    }
    response = self.client.get("/api/status/overview")
    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.json()["backlog"]["totalItems"], 1)

  @patch("api.routers.actions.run_scrape")
  def test_scrape_action(self, run_scrape_mock):
    run_scrape_mock.return_value = {"message": "Scrape ok"}
    response = self.client.post("/api/actions/scrape", json={})
    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.json()["message"], "Scrape ok")

  @patch("api.routers.categories.approve_all_categories")
  def test_approve_all_categories(self, approve_all_mock):
    approve_all_mock.return_value = {"message": "Approved 4 categories."}
    response = self.client.post("/api/categories/approve-all")
    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.json()["message"], "Approved 4 categories.")

  @patch("api.routers.search.search_payload")
  def test_search_endpoint(self, search_payload_mock):
    search_payload_mock.return_value = {
      "answer": "ok",
      "itemMatches": [],
      "categoryMatches": [],
      "mediaMatches": [],
      "context": "",
    }
    response = self.client.post("/api/search", json={"question": "hello"})
    self.assertEqual(response.status_code, 200)
    self.assertEqual(response.json()["answer"], "ok")


if __name__ == "__main__":
  unittest.main()
