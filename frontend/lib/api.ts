import type {
  ActionResult,
  Category,
  PaginatedItems,
  SavedItem,
  SearchResponse,
  StatusOverview,
} from "@/lib/types";

const API_BASE = process.env.NEXT_PUBLIC_API_BASE_URL ?? "http://127.0.0.1:8000";
const API_TIMEOUT_MS = 4000;
const SEARCH_TIMEOUT_MS = 30000;
const ITEMS_TIMEOUT_MS = 12000;

type ApiFetchOptions = RequestInit & {
  timeoutMs?: number;
};

async function apiFetch<T>(path: string, init?: ApiFetchOptions): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = init?.timeoutMs ?? API_TIMEOUT_MS;
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      headers: {
        "Content-Type": "application/json",
        ...(init?.headers ?? {}),
      },
      cache: "no-store",
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof DOMException && error.name === "AbortError") {
      throw new Error(`SortIG API did not respond within ${timeoutMs / 1000}s. Start the Python API on http://127.0.0.1:8000.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || `API request failed: ${response.status}`);
  }
  return response.json() as Promise<T>;
}

export function getApiBase() {
  return API_BASE;
}

export function getOverview() {
  return apiFetch<StatusOverview>("/api/status/overview");
}

export function getItems(params: Record<string, string | number | undefined | null>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== "") {
      search.set(key, String(value));
    }
  }
  const query = search.toString();
  return apiFetch<PaginatedItems>(`/api/items${query ? `?${query}` : ""}`, {
    timeoutMs: ITEMS_TIMEOUT_MS,
  });
}

export function getItem(itemId: string) {
  return apiFetch<SavedItem>(`/api/items/${itemId}`);
}

export function getCategories() {
  return apiFetch<Category[]>("/api/categories");
}

export function getCategoryItems(categoryId: string) {
  return apiFetch<SavedItem[]>(`/api/categories/${categoryId}/items`);
}

export function runAction(path: string, body?: Record<string, unknown>) {
  return apiFetch<ActionResult>(path, {
    method: "POST",
    body: body ? JSON.stringify(body) : undefined,
  });
}

export function searchRag(question: string, top_k: number, source_type?: string | null) {
  return apiFetch<SearchResponse>("/api/search", {
    method: "POST",
    body: JSON.stringify({ question, top_k, source_type: source_type || null }),
    timeoutMs: SEARCH_TIMEOUT_MS,
  });
}
