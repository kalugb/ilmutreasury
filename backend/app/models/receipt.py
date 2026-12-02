"""Pydantic models for the receipts feature (doc 06 §3)."""

from pydantic import BaseModel, ConfigDict, Field


class ReceiptUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    receipt_amount: float | None = Field(None, alias="receiptAmount", ge=0)
    description: str | None = None
    label: str | None = None


class ReceiptGroup(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    ids: list[str] = Field(..., min_length=1)
    name: str


class ReceiptDelete(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    ids: list[str] = Field(..., min_length=1)
    confirm_linked: bool = Field(False, alias="confirmLinked")


class DuplicateReviewIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    status: str = Field(..., pattern="^(dismissed|confirmed)$")
