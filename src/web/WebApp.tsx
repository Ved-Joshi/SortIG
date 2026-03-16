import { useEffect, useState } from "react";
import type { PersonalSearchResponse, PersonalServiceSnapshot } from "@/lib/personalService";

type ServiceItem = {
  id: string;
  shortcode: string;
  creatorHandle: string;
  canonicalUrl: string;
  thumbnailUrl?: string;
  semanticSummary?: string;
  summaryText?: string;
  categoryIds?: string[];
  hashtags?: string[];
  updatedAt?: string;
};

function emptySnapshot(baseUrl: string): PersonalServiceSnapshot {
  return {
    healthy: false,
    baseUrl,
    itemCount: 0,
    indexedCount: 0,
    embeddingModel: "gemini-embedding-2-preview",
    generatorModel: "gemini-2.0-flash",
    categories: [],
    lastIndexedAt: null,
    lastCategorizedAt: null,
    statusMessage: "Service unavailable.",
  };
}

async function serviceFetch<T>(baseUrl: string, path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${baseUrl.replace(/\/+$/, "")}${path}`, init);
  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`${response.status} ${errorText}`.slice(0, 400));
  }
  return (await response.json()) as T;
}

export function WebApp() {
  const [baseUrl, setBaseUrl] = useState("http://127.0.0.1:4318");
  const [snapshot, setSnapshot] = useState<PersonalServiceSnapshot>(emptySnapshot("http://127.0.0.1:4318"));
  const [items, setItems] = useState<ServiceItem[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("Start the local service, then scrape your Instagram Saved reels.");
  const [query, setQuery] = useState("");
  const [searchResults, setSearchResults] = useState<PersonalSearchResponse>({ query: "", hits: [] });

  async function refresh() {
    try {
      const [nextSnapshot, nextItems] = await Promise.all([
        serviceFetch<PersonalServiceSnapshot>(baseUrl, "/snapshot"),
        serviceFetch<{ items: ServiceItem[] }>(baseUrl, "/items"),
      ]);
      setSnapshot(nextSnapshot);
      setItems(nextItems.items);
    } catch (error) {
      setSnapshot(emptySnapshot(baseUrl));
      setMessage(error instanceof Error ? error.message : "Could not reach the local service.");
    }
  }

  useEffect(() => {
    void refresh();
    const interval = window.setInterval(() => {
      void refresh();
    }, 3000);
    return () => window.clearInterval(interval);
  }, [baseUrl]);

  async function runAction(label: string, action: () => Promise<void>) {
    setBusy(label);
    try {
      await action();
      await refresh();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unknown local app error");
    } finally {
      setBusy(null);
    }
  }

  const categoriesById = new Map(snapshot.categories.map((category) => [category.id, category] as const));

  return (
    <div className="shell">
      <section className="hero">
        <div className="section-title">
          <div>
            <h1>SortIG Local App</h1>
            <p>Scrape Instagram Saved locally, generate a summary for every reel, and classify from those summaries.</p>
          </div>
          <div className="inline-actions">
            <input value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="Service URL" />
            <button className="ghost" disabled={busy !== null} onClick={() => void refresh()}>
              Refresh
            </button>
          </div>
        </div>
        <div className="stats">
          <div className="stat">
            <strong>{snapshot.itemCount}</strong>
            <span className="muted">Scraped reels</span>
          </div>
          <div className="stat">
            <strong>{(snapshot as PersonalServiceSnapshot & { summaryCount?: number }).summaryCount ?? 0}</strong>
            <span className="muted">Summaries</span>
          </div>
          <div className="stat">
            <strong>{snapshot.indexedCount}</strong>
            <span className="muted">Indexed</span>
          </div>
          <div className="stat">
            <strong>{snapshot.categories.length}</strong>
            <span className="muted">Categories</span>
          </div>
        </div>
        <div className="progress-panel">
          <div className="progress-card">
            <div className="section-title">
              <strong>Service</strong>
              <span className="pill">{snapshot.healthy ? "online" : "offline"}</span>
            </div>
            <div className="meta">{snapshot.statusMessage}</div>
            <div className="meta">
              embeddings: {snapshot.embeddingModel} • summaries: {snapshot.generatorModel}
            </div>
          </div>
          <div className="progress-card">
            <div className="section-title">
              <strong>Pipeline</strong>
            </div>
            <div className="inline-actions">
              <button
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Scraping", async () => {
                    const result = await serviceFetch<{ importedCount: number }>(baseUrl, "/scrape/saved", { method: "POST" });
                    setMessage(`Scraped ${result.importedCount} saved reels/posts from Instagram.`);
                  })
                }
              >
                {busy === "Scraping" ? "Scraping..." : "Scrape Saved"}
              </button>
              <button
                className="secondary"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Summarizing", async () => {
                    const result = await serviceFetch<{ updatedCount: number }>(baseUrl, "/summaries/refresh", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ onlyMissing: false }),
                    });
                    setMessage(`Generated or refreshed ${result.updatedCount} reel summaries.`);
                  })
                }
              >
                Refresh Summaries
              </button>
              <button
                className="secondary"
                disabled={busy !== null}
                onClick={() =>
                  void runAction("Running pipeline", async () => {
                    const result = await serviceFetch<{
                      importedCount: number;
                      summarizedCount: number;
                      indexedCount: number;
                      categoryCount: number;
                    }>(baseUrl, "/pipeline/run", { method: "POST" });
                    setMessage(
                      `Imported ${result.importedCount}, summarized ${result.summarizedCount}, indexed ${result.indexedCount}, categorized ${result.categoryCount}.`,
                    );
                  })
                }
              >
                Run Full Pipeline
              </button>
            </div>
          </div>
        </div>
        <div className="muted">{message}</div>
      </section>

      <section className="card">
        <div className="section-title">
          <h2>Semantic Search</h2>
        </div>
        <div className="toolbar">
          <input
            placeholder="Search what your saved reels are about"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button
            disabled={busy !== null || !query.trim()}
            onClick={() =>
              void runAction("Searching", async () => {
                const result = await serviceFetch<PersonalSearchResponse>(baseUrl, "/search", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ query, limit: 8 }),
                });
                setSearchResults(result);
                setMessage(`Found ${result.hits.length} semantic matches.`);
              })
            }
          >
            Search
          </button>
        </div>
        {searchResults.hits.length > 0 && (
          <div className="list">
            {searchResults.hits.map((hit) => (
              <article className="list-item" key={hit.itemId}>
                <div className="section-title">
                  <strong>{items.find((item) => item.id === hit.itemId)?.shortcode ?? hit.itemId}</strong>
                  <span className="pill">{Math.round(hit.score * 100)}%</span>
                </div>
                <div className="meta">{hit.summaryText}</div>
                <div className="pill-row">
                  {hit.categoryIds.map((categoryId) => (
                    <span key={categoryId}>{categoriesById.get(categoryId)?.name ?? categoryId}</span>
                  ))}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="card">
        <div className="section-title">
          <h2>Categories</h2>
          <span className="pill">{snapshot.categories.length}</span>
        </div>
        <div className="list">
          {snapshot.categories.map((category) => (
            <article className="list-item" key={category.id}>
              <div className="section-title">
                <div>
                  <strong>{category.name}</strong>
                  <div className="meta">{category.description}</div>
                </div>
                <span className="pill">{category.source}</span>
              </div>
              <div className="pill-row">
                <span>{category.supportingItemCount} supporting reels</span>
                <span>{Math.round(category.confidence * 100)}% confidence</span>
              </div>
              <div className="pill-row">
                {category.keywords.map((keyword) => (
                  <span key={keyword}>{keyword}</span>
                ))}
              </div>
            </article>
          ))}
          {snapshot.categories.length === 0 && <div className="muted">No categories yet. Run the full pipeline after scraping.</div>}
        </div>
      </section>

      <section className="card">
        <div className="section-title">
          <h2>Reels</h2>
          <span className="pill">{items.length}</span>
        </div>
        <div className="list">
          {items.map((item) => (
            <article className="list-item" key={item.id}>
              <div className="item-grid">
                {item.thumbnailUrl ? <img className="thumbnail" src={item.thumbnailUrl} alt="" /> : <div className="thumbnail thumbnail-fallback">IG</div>}
                <div className="stack">
                  <div className="section-title">
                    <div>
                      <strong>{item.creatorHandle ? `@${item.creatorHandle}` : item.shortcode}</strong>
                      <div className="meta">{item.canonicalUrl}</div>
                    </div>
                    <div className="pill-row">
                      {(item.categoryIds ?? []).map((categoryId) => (
                        <span key={categoryId}>{categoriesById.get(categoryId)?.name ?? categoryId}</span>
                      ))}
                    </div>
                  </div>
                  <div className="meta">{item.semanticSummary || item.summaryText || "No summary yet."}</div>
                  <div className="pill-row">
                    {(item.hashtags ?? []).slice(0, 6).map((hashtag) => (
                      <span key={hashtag}>{hashtag}</span>
                    ))}
                  </div>
                </div>
              </div>
            </article>
          ))}
          {items.length === 0 && <div className="muted">Nothing scraped yet.</div>}
        </div>
      </section>
    </div>
  );
}
