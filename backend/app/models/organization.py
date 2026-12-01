from pydantic import BaseModel, ConfigDict, Field


class CreateOrganizationRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    org_name: str = Field(alias="orgName", min_length=1)
    # Accepted in the body for contract compatibility, but the server
    # always takes the owner from the session.
    owner_id: str = Field(alias="ownerId")


class UpdateOrganizationRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    org_name: str = Field(alias="orgName", min_length=1)
