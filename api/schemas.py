from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field


class BacklogStatus(BaseModel):
  totalItems: int
  pendingMedia: int
  pendingSummaries: int
  readySummaries: int
  failedSummaries: int
  pendingSummaryEmbeddings: int


class WorkerStatus(BaseModel):
  enabled: bool
  state: Literal["idle", "running"]
  processedBatches: int
  processedItems: int
  lastMessage: str
  lastRunStartedAt: Optional[float | str] = None
  lastRunCompletedAt: Optional[float | str] = None


class EventRecord(BaseModel):
  id: int
  kind: str
  message: str
  data: Dict[str, Any] = Field(default_factory=dict)
  timestamp: str


class SavedItem(BaseModel):
  id: str
  instagramShortcode: str
  title: Optional[str] = None
  canonicalUrl: str
  mediaType: str
  creatorHandle: Optional[str] = None
  captionText: Optional[str] = None
  visibleText: Optional[str] = None
  hashtags: List[str] = Field(default_factory=list)
  localMediaPath: Optional[str] = None
  localThumbPath: Optional[str] = None
  previewUrl: Optional[str] = None
  mediaDownloadStatus: str
  summaryText: Optional[str] = None
  summaryJson: Optional[Dict[str, Any]] = None
  summaryStatus: str
  summaryStrategy: Optional[str] = None
  summaryAttempts: int = 0
  summaryError: Optional[str] = None
  summaryErrorCode: Optional[str] = None
  approvedCategoryId: Optional[str] = None
  approvedCategoryName: Optional[str] = None
  metadata: Dict[str, Any] = Field(default_factory=dict)
  summaryInputMetadata: Optional[Dict[str, Any]] = None
  updatedAt: Optional[str] = None


class Category(BaseModel):
  id: str
  name: str
  description: Optional[str] = None
  status: str
  candidateCount: int = 0
  metadata: Dict[str, Any] = Field(default_factory=dict)


class SearchResponse(BaseModel):
  answer: str
  itemMatches: List[Dict[str, Any]]
  categoryMatches: List[Dict[str, Any]]
  mediaMatches: List[Dict[str, Any]]
  context: str


class StatusOverview(BaseModel):
  backlog: BacklogStatus
  summarizeWorker: WorkerStatus
  embedWorker: WorkerStatus
  events: List[EventRecord]


class ScrapeRequest(BaseModel):
  max_items: Optional[int] = None
  media_batch_size: Optional[int] = None
  delay_seconds: Optional[float] = None


class SearchRequest(BaseModel):
  question: str
  top_k: Optional[int] = 5
  source_type: Optional[str] = None


class RenameCategoryRequest(BaseModel):
  name: str


class MergeCategoriesRequest(BaseModel):
  sourceCategoryId: str
  targetCategoryId: str


class ActionResult(BaseModel):
  message: str
  backlog: BacklogStatus
  summarizeWorker: WorkerStatus
  embedWorker: WorkerStatus
