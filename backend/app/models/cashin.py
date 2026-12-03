"""Pydantic models for the cash in feature (doc 10 §4)."""

from pydantic import BaseModel, ConfigDict, Field


class CashInDelete(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    org_id: str = Field(alias="orgId", min_length=1)
    ids: list[str] = Field(min_length=1)
