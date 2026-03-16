from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from api.services.workflows import list_items, retry_item_summary, serialize_item
from ingest import fetch_item


router = APIRouter(prefix="/api/items", tags=["items"])


@router.get("")
def get_items(
  summary_status: str | None = Query(default=None),
  media_type: str | None = Query(default=None),
  creator: str | None = Query(default=None),
  search: str | None = Query(default=None),
  limit: int = Query(default=100, ge=1, le=500),
  cursor: str | None = Query(default=None),
):
  return list_items(
    summary_status=summary_status,
    media_type=media_type,
    creator=creator,
    search=search,
    limit=limit,
    cursor=cursor,
  )


@router.get("/{item_id}")
def get_item(item_id: str):
  try:
    return serialize_item(fetch_item(item_id))
  except Exception as error:
    raise HTTPException(status_code=404, detail=str(error)) from error


@router.post("/{item_id}/retry-summary")
def post_retry_summary(item_id: str):
  return retry_item_summary(item_id)
