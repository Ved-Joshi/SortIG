from __future__ import annotations

from fastapi import APIRouter

from api.schemas import SearchRequest
from api.services.workflows import search_payload


router = APIRouter(prefix="/api/search", tags=["search"])


@router.post("")
def post_search(request: SearchRequest):
  return search_payload(
    question=request.question,
    top_k=request.top_k or 5,
    source_type=request.source_type,
  )
