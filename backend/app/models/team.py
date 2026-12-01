from typing import Optional

from pydantic import BaseModel, ConfigDict, Field


class Member(BaseModel):
    name: str
    role: str


class CreateTeamRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    org_id: str = Field(alias="orgId", min_length=1)
    # Accepted for contract compatibility; the server takes the owner
    # from the session.
    org_owner_id: Optional[str] = Field(alias="ownerId", default=None)
    team_name: str = Field(alias="name", min_length=1)
    budget: Optional[float] = None
    members: Optional[list[Member]] = None
    google_drive_folder_id: Optional[str] = Field(
        alias="googleDriveFolderId", default=None
    )


class UpdateTeamRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    team_name: Optional[str] = Field(alias="name", default=None)
    budget: Optional[float] = None
    members: Optional[list[Member]] = None
    google_drive_folder_id: Optional[str] = Field(
        alias="googleDriveFolderId", default=None
    )
