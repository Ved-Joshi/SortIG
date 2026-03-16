from __future__ import annotations

from fastapi import APIRouter

from api.schemas import MergeCategoriesRequest, RenameCategoryRequest
from api.services.workflows import (
  approve_all_categories,
  list_categories,
  rebuild_categories,
  serialize_category_items,
)
from classify import approve_category, reject_category, rename_category, merge_categories


router = APIRouter(prefix="/api/categories", tags=["categories"])


@router.get("")
def get_categories():
  return list_categories()


@router.get("/{category_id}/items")
def get_category_items(category_id: str):
  return serialize_category_items(category_id)


@router.post("/approve-all")
def post_approve_all():
  return approve_all_categories()


@router.post("/{category_id}/approve")
def post_approve(category_id: str):
  category = approve_category(category_id)
  return {"message": f"Approved {category['name']}."}


@router.post("/{category_id}/reject")
def post_reject(category_id: str):
  category = reject_category(category_id)
  return {"message": f"Rejected {category['name']}."}


@router.post("/{category_id}/rename")
def post_rename(category_id: str, request: RenameCategoryRequest):
  category = rename_category(category_id, request.name)
  return {"message": f"Renamed category to {category['name']}."}


@router.post("/merge")
def post_merge(request: MergeCategoriesRequest):
  merge_categories(request.sourceCategoryId, request.targetCategoryId)
  return {"message": "Merged categories."}


@router.post("/rebuild")
def post_rebuild():
  return rebuild_categories()
