# SortIG — Multimodal RAG Search for Instagram Saved

Search your Instagram Saved library by meaning, not scrolling: reels and posts are embedded natively (text, image, and video) with Gemini, summarized into structured descriptions, and indexed in Supabase pgvector for semantic retrieval and classification. Runs locally — FastAPI backend, Next.js dashboard.

## Highlights

- **Native multimodal embeddings** (`gemini-embedding-2-preview`) over text, image, and video — no OCR/transcript-only bottleneck.
- **Dual-index retrieval**: a native media index plus a summary-first classification index, so search and auto-categorization use the signal each is best at.
- **Chunk-level video understanding**: long reels are split with ffmpeg, each chunk summarized by Gemini, then synthesized into one structured summary.
- **Fail-first summarization**: if Gemini can't produce a real media-based summary, the item stays retryable and the UI shows why — no silent downgrade to fallback text.
- **Local-only by design**: your saved library and embeddings stay on your machine/Supabase project; ingestion attaches to your existing Chrome session via Playwright/CDP.

Setup, architecture, and pipeline details below.

---

SortIG is now a local-only multimodal RAG app for your Instagram Saved library with:
- a Python API on `http://127.0.0.1:8000`
- a Next.js dashboard on `http://127.0.0.1:3000`

It is built around:
- `gemini-embedding-2-preview` for native text, image, and video embeddings
- `gemini-3.1-flash-lite-preview` for structured summaries
- Supabase Postgres + pgvector for storage and retrieval
- FastAPI for the local backend
- Next.js + Tailwind + shadcn-style components for the local UI
- Playwright attached to your existing Chrome session via CDP
- `ffmpeg` for reel chunking and thumbnails

Long reels are summarized with chunk-level media understanding:
- short reels are summarized directly from the downloaded video
- long reels are chunked first
- each chunk gets its own Gemini description
- the final reel summary is synthesized from those chunk summaries plus scraped metadata

The pipeline is dual-indexed:
- `media_documents.embedding` is the native retrieval index
- `items.summary_embedding` is the summary-first classification index

Classification is driven by `summary_text`, not raw OCR or transcript fragments.

Summary generation is now fail-first for videos:
- videos no longer silently downgrade to `fallback_text`
- short videos try inline Gemini summarization first, then Gemini Files API
- long videos summarize chunk-by-chunk, with Files API fallback per chunk
- if Gemini cannot produce a real media-based summary, the item stays retryable/failed and the UI shows why

## Project Layout

```text
.
├── .env
├── api/
│   ├── main.py
│   ├── routers/
│   ├── schemas.py
│   ├── services/
│   └── state.py
├── frontend/
│   ├── app/
│   ├── components/
│   ├── hooks/
│   ├── lib/
│   └── ...
├── requirements.txt
├── config.py
├── migration.sql
├── chrome_session.py
├── instagram_scraper.py
├── video_chunker.py
├── summarizer.py
├── ingest.py
├── classify.py
├── query.py
├── app.py
├── assets/
│   ├── docs/
│   ├── images/
│   ├── reels/
│   ├── video_chunks/
│   └── thumbs/
├── tmp/
└── supabase/
    └── migrations/
```

## Prerequisites

- macOS
- Python 3.11 recommended
- `ffmpeg` on `PATH`
- a Supabase project with pgvector support
- a Gemini API key
- Chrome installed at `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`

## Install

Create and activate a virtualenv if you want one, then install dependencies:

```bash
python3.11 -m venv .venv311
source .venv311/bin/activate
python -m pip install -r requirements.txt
python -m playwright install chromium
```

`python3.14` on this machine hit dependency friction in the current `supabase` stack; `python3.11` validated cleanly.

Populate `.env`:

```env
GEMINI_API_KEY=...
SUPABASE_URL=https://<project-ref>.supabase.co
SUPABASE_KEY=<anon-or-service-key>
GEMINI_MEDIA_BATCH_SIZE=3
GEMINI_SUMMARY_BATCH_SIZE=5
GEMINI_EMBED_BATCH_SIZE=20
GEMINI_REQUEST_DELAY_SECONDS=1.0
CHROME_DEBUG_PORT=9222
CHROME_PROFILE_DIR=/Users/<you>/Library/Application Support/Google/Chrome
CHROME_PROFILE_NAME=Default
CHROME_DEBUG_USER_DATA_DIR=/Users/<you>/SortIG/tmp/chrome-debug-profile
CHROME_BINARY=/Applications/Google Chrome.app/Contents/MacOS/Google Chrome
INSTAGRAM_SAVED_URL=https://www.instagram.com/ved.josh1/saved/all-posts/
EMBEDDING_MODEL=gemini-embedding-2-preview
LLM_MODEL=gemini-3.1-flash-lite-preview
EMBEDDING_DIM=1536
```

## Supabase Setup

Install the Supabase CLI if it is not already available:

```bash
brew install supabase/tap/supabase
```

Then:

```bash
supabase login
supabase init
supabase link --project-ref <your-project-ref>
supabase db push
```

`migration.sql` is mirrored at [supabase/migrations/20250101000000_init.sql](/Users/vedjoshi/SortIG/supabase/migrations/20250101000000_init.sql).

## Chrome Session Workflow

This app uses a dedicated debug Chrome profile over CDP.

If Chrome is not already exposing a debugging endpoint, start it like this:

```bash
open -na 'Google Chrome' --args --remote-debugging-port=9222 '--user-data-dir=/Users/<you>/SortIG/tmp/chrome-debug-profile' --profile-directory=Default --no-first-run --no-default-browser-check
```

Then make sure you are logged into Instagram in that debug Chrome session.

Important: current Chrome versions block remote debugging against the default Chrome data directory. That means this app should not target your everyday Chrome profile directory anymore. Use `CHROME_DEBUG_USER_DATA_DIR` and log into Instagram in that debug profile once.

## Run

Start the Python API:

```bash
source .venv311/bin/activate
python -m uvicorn api.main:app --host 127.0.0.1 --port 8000
```

Use the non-reload server shown above. In this repo, `--reload` has been prone to leaving a dead listener on `127.0.0.1:8000`, which makes the dashboard and library look empty even though the data is still in Supabase.

Then start the frontend:

```bash
cd frontend
npm install
npm run dev
```

Open `http://127.0.0.1:3000`.

For the simplest local startup, run both services together:

```bash
cd /Users/vedjoshi/SortIG
npm run app:dev
```

That starts:
- FastAPI on `http://127.0.0.1:8000`
- Next.js on `http://127.0.0.1:3000`

## Test It

Use this exact sequence for a first real run:

1. Create and fill [/Users/vedjoshi/SortIG/.env](/Users/vedjoshi/SortIG/.env) with your Gemini key, Supabase URL, and Supabase key.
2. Create the Python 3.11 environment and install dependencies:

```bash
cd /Users/vedjoshi/SortIG
python3.11 -m venv .venv311
source .venv311/bin/activate
python -m pip install -r requirements.txt
python -m playwright install chromium
```

3. Install and configure Supabase CLI if you have not already:

```bash
brew install supabase/tap/supabase
supabase login
supabase init
supabase link --project-ref <your-project-ref>
supabase db push
```

4. Start debug Chrome with its own user data directory:

```bash
open -na 'Google Chrome' --args --remote-debugging-port=9222 '--user-data-dir=/Users/<you>/SortIG/tmp/chrome-debug-profile' --profile-directory=Default --no-first-run --no-default-browser-check
```

5. In that debug Chrome window, log into Instagram and make sure your Saved page is accessible.
6. Start the API:

```bash
cd /Users/vedjoshi/SortIG
source .venv311/bin/activate
python -m uvicorn api.main:app --host 127.0.0.1 --port 8000
```

   Do not add `--reload` here.

7. Start the frontend:

```bash
cd /Users/vedjoshi/SortIG/frontend
npm install
npm run dev
```

8. Open `http://127.0.0.1:3000`.
9. In the dashboard:
   - click `Scrape Saved` to scrape and store everything while only processing the first Gemini batch
   - click `Summarize All` to process pending summaries every minute
   - click `Embed All Summaries` to process pending summary embeddings and refresh categories
   - click `Run Full Pipeline` to start scrape plus both background workers
10. In `/library`, confirm items, summaries, and previews are appearing.
11. In `/categories`, rebuild or approve categories.
12. In `/search`, try semantic queries across your saved items.

## App Routes

### `/`
- backlog cards
- summarize worker status
- embed worker status
- pipeline actions
- recent activity feed

### `/library`
- item filters
- table of saved items
- split-pane detail view with preview and summary

### `/categories`
- categories table
- rebuild categories
- approve all
- per-category approve/reject/rename/merge actions

### `/search`
- semantic search
- grouped item/category/media matches
- answer and context display

## Data Model

### `items`
- one row per saved Instagram reel/post/image
- stores canonical item metadata plus:
  - `summary_text`
  - `summary_json`
  - `summary_embedding`
  - `summary_status`
  - `summary_strategy`
  - `summary_attempts`
  - `summary_error`
  - `summary_input_metadata`
  - `approved_category_id`

### `media_documents`
- one row per retrievable modality document
- stores:
  - text support embeddings
  - native image embeddings
  - native video embeddings
  - chunk embeddings for long reels
  - thumbnail embeddings

### `categories`
- proposed, approved, or rejected categories

### `item_category_candidates`
- candidate item-to-category mappings with score and rationale

## Pipeline

1. Attach to Chrome
2. Navigate to Instagram Saved
3. Auto-scroll and collect saved reels/posts/images
4. Open detail pages and collect richer metadata
5. Download media locally when Instagram exposes usable URLs
6. Chunk long reels with `ffmpeg`
7. Ingest native embeddings into Supabase
8. Generate structured summaries with Gemini
9. Embed summaries
10. Propose categories from summary clusters
11. Search across both retrieval layers

## Working Within Free Tier

The app now does quota-aware batching on its side:

- scraped items are stored immediately
- media embeddings are processed only for pending items
- summaries are generated only for pending items
- summary embeddings are created in text batches
- Gemini calls can be spaced out with a per-call delay

For a large Saved backlog, the intended workflow is:

1. scrape once
2. use small batch sizes like `2-3` media items and `5` summaries
3. click `Summarize All` and `Embed All Summaries`
4. watch the backlog counters drain

This is meant to keep you inside free-tier quotas instead of trying to process everything in one burst.

## Important Limitations

- Instagram scraping is DOM- and network-shape-dependent.
- Media download is best-effort and may fail for some saved items.
- If Chrome is already running without remote debugging, you may need to restart it with `--remote-debugging-port=9222`.
- This repo is personal-use oriented, not production hardened.

## Validation

Basic structural validation:

```bash
python3 -m py_compile config.py chrome_session.py instagram_scraper.py video_chunker.py ingest.py summarizer.py classify.py query.py app.py
```

## Current Status

Implemented:
- Chrome CDP attachment
- Instagram Saved scraping for reels and saved posts/images
- local media download when URLs are discoverable
- video chunking and thumbnail extraction
- Supabase schema and retrieval RPCs
- Gemini summary generation
- summary-first category proposal
- Gradio review/search UI

Not fully validated in this repo without your credentials/session:
- live Supabase migration push
- live Instagram scrape against your account
- live Gemini embedding/summary calls
