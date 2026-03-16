# SortIG Personal Service

This service is the local backend for the new SortIG web app.

## Responsibilities

- scrape Instagram Saved locally with Playwright
- store scraped reels/posts
- generate a `semanticSummary` for each item
- embed items for retrieval
- generate categories from summary-based embeddings
- answer semantic search queries

## Endpoints

- `GET /health`
- `GET /snapshot`
- `GET /items`
- `POST /scrape/saved`
- `POST /summaries/refresh`
- `POST /items/import`
- `POST /index/rebuild`
- `POST /categories/refresh`
- `POST /pipeline/run`
- `POST /search`

## Run

```bash
npm run service:dev
```

Optional environment:

```bash
export GEMINI_API_KEY=your_key
export SORTIG_SERVICE_PORT=4318
export SORTIG_EMBEDDING_MODEL=gemini-embedding-2-preview
export SORTIG_GENERATOR_MODEL=gemini-2.0-flash
```

## Storage

- item/category data: `personal-service/data/store.json`
- Playwright Chrome profile: `personal-service/data/chrome-profile`

## Notes

- The scraper launches a persistent local Chromium profile so you can stay logged into Instagram between runs.
- If Gemini is not configured, the service falls back to local summaries/embeddings so the full stack still runs.
- Classification is intended to happen off `semanticSummary`, not raw scraped text.
