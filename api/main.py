from __future__ import annotations

from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles

from api.routers.actions import router as actions_router
from api.routers.categories import router as categories_router
from api.routers.items import router as items_router
from api.routers.search import router as search_router
from api.routers.status import router as status_router
from api.services.workflows import ensure_worker_thread, stop_worker_thread
from config import IMAGES_DIR, REELS_DIR, THUMBS_DIR


app = FastAPI(title="SortIG API", version="0.1.0")

app.add_middleware(
  CORSMiddleware,
  allow_origins=["http://127.0.0.1:3000", "http://localhost:3000"],
  allow_credentials=True,
  allow_methods=["*"],
  allow_headers=["*"],
)


@app.on_event("startup")
def on_startup() -> None:
  ensure_worker_thread()


@app.on_event("shutdown")
def on_shutdown() -> None:
  stop_worker_thread()


@app.get("/health")
def health():
  return {"ok": True}


app.include_router(status_router)
app.include_router(actions_router)
app.include_router(items_router)
app.include_router(categories_router)
app.include_router(search_router)


for route_path, directory in [
  ("/api/media/reels", REELS_DIR),
  ("/api/media/images", IMAGES_DIR),
  ("/api/media/thumbs", THUMBS_DIR),
]:
  Path(directory).mkdir(parents=True, exist_ok=True)
  app.mount(route_path, StaticFiles(directory=str(directory)), name=route_path.replace("/", "_"))
