"""Pydantic models for the reimbursement feature (doc 11 §4)."""

from datetime import date as date_type
from typing import Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

Status = Literal["Reimbursed", "Not reimbursed"]


class ReceiptInvolved(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    receipt_ids: list[str] = Field(default_factory=list, alias="receiptIds", max_length=100)

    @field_validator("receipt_ids", mode="before")
    @classmethod
    def strip_ids(cls, value):
        return [i.strip() for i in (value or []) if i and i.strip()]


class ReimbursementCreate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    org_id: str = Field(alias="orgId", min_length=1)
    name: str = Field(min_length=1, max_length=200)
    date: date_type
    team_involved_id: Optional[str] = Field(None, alias="teamInvolvedId")
    team_involved: Optional[str] = Field(None, alias="teamInvolved", max_length=200)
    amount: float = Field(ge=0)
    status: Status = "Not reimbursed"
    receipt_involved: Optional[ReceiptInvolved] = Field(None, alias="receiptInvolved")


class ReimbursementUpdate(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    name: Optional[str] = Field(None, min_length=1, max_length=200)
    date: Optional[date_type] = None
    team_involved_id: Optional[str] = Field(None, alias="teamInvolvedId")
    team_involved: Optional[str] = Field(None, alias="teamInvolved", max_length=200)
    amount: Optional[float] = Field(None, ge=0)
    status: Optional[Status] = None
    receipt_involved: Optional[ReceiptInvolved] = Field(None, alias="receiptInvolved")


class ReimbursementDelete(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    org_id: str = Field(alias="orgId", min_length=1)
    ids: list[str] = Field(min_length=1)
