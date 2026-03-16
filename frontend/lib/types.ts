export type BacklogStatus = {
  totalItems: number;
  pendingMedia: number;
  pendingSummaries: number;
  readySummaries: number;
  failedSummaries: number;
  pendingSummaryEmbeddings: number;
};

export type WorkerStatus = {
  enabled: boolean;
  state: "idle" | "running";
  processedBatches: number;
  processedItems: number;
  lastMessage: string;
  lastRunStartedAt?: string | number | null;
  lastRunCompletedAt?: string | number | null;
};

export type SavedItem = {
  id: string;
  instagramShortcode: string;
  title?: string | null;
  canonicalUrl: string;
  mediaType: "reel" | "video" | "image" | "post" | string;
  creatorHandle?: string | null;
  captionText?: string | null;
  visibleText?: string | null;
  hashtags: string[];
  localMediaPath?: string | null;
  localThumbPath?: string | null;
  previewUrl?: string | null;
  mediaDownloadStatus: string;
  summaryText?: string | null;
  summaryJson?: Record<string, unknown> | null;
  summaryStatus: "pending" | "running" | "ready" | "failed" | "needs_retry" | "impossible" | string;
  summaryStrategy?: string | null;
  summaryAttempts: number;
  summaryError?: string | null;
  summaryErrorCode?: string | null;
  approvedCategoryId?: string | null;
  approvedCategoryName?: string | null;
  metadata: Record<string, unknown>;
  summaryInputMetadata?: Record<string, unknown> | null;
  updatedAt?: string | null;
  candidateScore?: number;
  candidateRationale?: Record<string, unknown>;
};

export type Category = {
  id: string;
  name: string;
  description?: string | null;
  status: "proposed" | "approved" | "rejected" | string;
  candidateCount: number;
  metadata: Record<string, unknown>;
};

export type EventRecord = {
  id: number;
  kind: string;
  message: string;
  data: Record<string, unknown>;
  timestamp: string;
};

export type SearchResponse = {
  answer: string;
  itemMatches: Array<Record<string, unknown>>;
  categoryMatches: Array<Record<string, unknown>>;
  mediaMatches: Array<Record<string, unknown>>;
  context: string;
};

export type ActionResult = {
  message: string;
  backlog: BacklogStatus;
  summarizeWorker: WorkerStatus;
  embedWorker: WorkerStatus;
};

export type StatusOverview = {
  backlog: BacklogStatus;
  summarizeWorker: WorkerStatus;
  embedWorker: WorkerStatus;
  events: EventRecord[];
};

export type PaginatedItems = {
  items: SavedItem[];
  nextCursor: string | null;
  total: number;
};
