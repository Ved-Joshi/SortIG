from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

ROOT = Path(__file__).resolve().parent
ASSETS_DIR = ROOT / "assets"
DOCS_DIR = ASSETS_DIR / "docs"
IMAGES_DIR = ASSETS_DIR / "images"
REELS_DIR = ASSETS_DIR / "reels"
VIDEO_CHUNKS_DIR = ASSETS_DIR / "video_chunks"
THUMBS_DIR = ASSETS_DIR / "thumbs"
TMP_DIR = ROOT / "tmp"
SUPABASE_MIGRATIONS_DIR = ROOT / "supabase" / "migrations"

for directory in [DOCS_DIR, IMAGES_DIR, REELS_DIR, VIDEO_CHUNKS_DIR, THUMBS_DIR, TMP_DIR, SUPABASE_MIGRATIONS_DIR]:
    directory.mkdir(parents=True, exist_ok=True)

GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
SUPABASE_URL = os.getenv("SUPABASE_URL", "").strip()
SUPABASE_KEY = os.getenv("SUPABASE_KEY", "").strip()

CHROME_DEBUG_PORT = int(os.getenv("CHROME_DEBUG_PORT", "9222"))
CHROME_PROFILE_DIR = os.getenv(
    "CHROME_PROFILE_DIR",
    str(Path.home() / "Library/Application Support/Google/Chrome"),
).strip()
CHROME_PROFILE_NAME = os.getenv("CHROME_PROFILE_NAME", "Default").strip()
CHROME_DEBUG_USER_DATA_DIR = os.getenv(
    "CHROME_DEBUG_USER_DATA_DIR",
    str(TMP_DIR / "chrome-debug-profile"),
).strip()
CHROME_BINARY = os.getenv(
    "CHROME_BINARY",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
).strip()
INSTAGRAM_SAVED_URL = os.getenv(
    "INSTAGRAM_SAVED_URL",
    "https://www.instagram.com/ved.josh1/saved/all-posts/",
).strip()

EMBEDDING_MODEL = os.getenv("EMBEDDING_MODEL", "gemini-embedding-2-preview").strip()
EMBEDDING_DIM = int(os.getenv("EMBEDDING_DIM", "1536"))
LLM_MODEL = os.getenv("LLM_MODEL", "gemini-3.1-flash-lite-preview").strip()
GEMINI_MEDIA_BATCH_SIZE = int(os.getenv("GEMINI_MEDIA_BATCH_SIZE", "3"))
GEMINI_SUMMARY_BATCH_SIZE = int(os.getenv("GEMINI_SUMMARY_BATCH_SIZE", "5"))
GEMINI_EMBED_BATCH_SIZE = int(os.getenv("GEMINI_EMBED_BATCH_SIZE", "20"))
GEMINI_REQUEST_DELAY_SECONDS = float(os.getenv("GEMINI_REQUEST_DELAY_SECONDS", "1.0"))

VIDEO_MAX_SECONDS = 128
VIDEO_SEGMENT_DURATION = 97
VIDEO_SEGMENT_OVERLAP = 15
CHROME_CDP_URL = f"http://127.0.0.1:{CHROME_DEBUG_PORT}"


def require_supabase() -> None:
    if not SUPABASE_URL or not SUPABASE_KEY:
        raise RuntimeError("SUPABASE_URL and SUPABASE_KEY must be set in .env.")


def require_gemini() -> None:
    if not GEMINI_API_KEY:
        raise RuntimeError("GEMINI_API_KEY must be set in .env.")
