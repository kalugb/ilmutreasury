"""Excel export tools for the agent chat (doc 15).

No LangChain here: each tool is a Groq/OpenAI function spec plus an
async handler that receives the per-run context dict
``{owner_id, org_id, mongo, files, skills_loaded}``. Tools only build
workbook bytes in memory; the router uploads them after the run.
"""

import json
import logging

from pydantic import BaseModel, Field

from app.routers.teams import COLLECTION_NAME, _verify_org_owner
from app.routers.google_drive import RECEIPTS_COLLECTION, _receipt_metadata
from app.services.ai import excel
from app.services.duplicates import annotate
from app.services.reimbursement import receipt_key, receipt_links
from bson import ObjectId
from fastapi import HTTPException

logger = logging.getLogger(__name__)

MAX_FILES_PER_TURN = 3


class SheetIn(BaseModel):
    name: str = Field(description="Sheet name, under 31 characters")
    columns: list[str] = Field(description="Column headers, in order")
    rows: list[list[str | float | int | None]] = Field(
        description="Data rows; each row is a list matching the columns"
    )
    money_columns: list[str] = Field(
        default_factory=list,
        description="Columns holding amounts as plain numbers (no 'RM')",
    )
    date_columns: list[str] = Field(
        default_factory=list,
        description="Columns holding dates as YYYY-MM-DD strings",
    )


class GenerateSpreadsheetArgs(BaseModel):
    title: str
    sheets: list[SheetIn]


class GenerateReportArgs(BaseModel):
    kind: str
    team_name: str | None = None
    as_data: bool = False


TOOL_SPECS = [
    {
        "type": "function",
        "function": {
            "name": "load_skill",
            "description": (
                "Load the excel skill guidance before making any "
                "spreadsheet file. Call this first when the user asks "
                "for a spreadsheet, Excel, xlsx, download or export."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "name": {
                        "type": "string",
                        "enum": ["excel"],
                        "description": "The skill to load",
                    }
                },
                "required": ["name"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_report",
            "description": (
                "Build an xlsx report from the user's real treasury "
                "data. kind='team_receipts' exports receipts (leave "
                "team_name empty for every team); kind="
                "'budget_overview' exports each team's budget, spend "
                "and remaining. Use this for any real figures — never "
                "type real numbers into generate_spreadsheet."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "kind": {
                        "type": "string",
                        "enum": ["team_receipts", "budget_overview"],
                    },
                    "team_name": {
                        "type": "string",
                        "description": (
                            "Exact team name; omit for every team"
                        ),
                    },
                    "as_data": {
                        "type": "boolean",
                        "description": (
                            "true = return the figures as JSON in the "
                            "tool result so you can list them in chat "
                            "(default for questions); false = build and "
                            "attach an xlsx file (only when the user "
                            "asked for a spreadsheet)"
                        ),
                    },
                },
                "required": ["kind"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "generate_spreadsheet",
            "description": (
                "Build an xlsx from a table you wrote yourself (plan, "
                "template, checklist). Never use it for real receipts "
                "or budgets, and never present invented figures as "
                "real records."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "title": {"type": "string"},
                    "sheets": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": {"type": "string"},
                                "columns": {
                                    "type": "array",
                                    "items": {"type": "string"},
                                },
                                "rows": {"type": "array", "items": {"type": "array"}},
                                "money_columns": {
                                    "type": "array",
                                    "items": {"type": "string"},
                                },
                                "date_columns": {
                                    "type": "array",
                                    "items": {"type": "string"},
                                },
                            },
                            "required": ["name", "columns", "rows"],
                        },
                    },
                },
                "required": ["title", "sheets"],
            },
        },
    },
]

TOOL_HANDLERS: dict[str, object] = {}


def tool_handler(fn):
    TOOL_HANDLERS[fn.__name__] = fn
    return fn


def _add_file(ctx: dict, title: str, sheets: list[dict], ai_made: bool, kind: str) -> str:
    style = excel.load_style()
    try:
        data = excel.build_workbook(title, sheets, style, ai_made)
    except ValueError as exc:
        return f"Not created: {exc}"
    name = excel.safe_filename(title)
    rows = sum(len(sheet.get("rows") or []) for sheet in sheets)
    for existing in ctx["files"]:
        if existing["name"] == name:
            # Small models repeat calls: replace, don't pile up.
            existing.update(
                {"data": data, "kind": kind, "rows": rows}
            )
            return (
                f"Created '{name}' ({rows} row(s)). It is attached "
                "below your reply. The task is done: now reply to the "
                "user in one or two sentences, do not call more tools."
            )
    if len(ctx["files"]) >= MAX_FILES_PER_TURN:
        return "Not created: at most 3 files per message."
    ctx["files"].append(
        {"name": name, "data": data, "kind": kind, "rows": rows}
    )
    return (
        f"Created '{name}' ({rows} row(s)). It is attached below your "
        "reply. The task is done: now reply to the user in one or two "
        "sentences, do not call more tools."
    )


@tool_handler
async def load_skill(ctx: dict, args: dict) -> str:
    name = args.get("name")
    if name != "excel":
        return "No such skill; only 'excel' is available."
    if "excel" in ctx["skills_loaded"]:
        return (
            "Already loaded above. Now call generate_report (real "
            "data) or generate_spreadsheet (your own table)."
        )
    ctx["skills_loaded"].add("excel")
    guidance = excel.load_guidance()
    if not guidance:
        return "No guidance available; keep files short and clearly titled."
    return guidance


async def _org_scope(ctx: dict):
    """Validate the run's org scope, returning an error string or the
    resolved (org_oid, org_filter, teams, receipts) read context."""
    mongo = ctx["mongo"]
    org_id = ctx.get("org_id") or ""
    if not org_id:
        return (
            "This chat has no organization selected. Ask the user to "
            "select an organization first, then try again."
        )
    try:
        org_oid = ObjectId(org_id)
    except Exception:
        return "The selected organization is invalid; ask the user to reselect it."
    try:
        await _verify_org_owner(mongo, org_oid, ctx["owner_id"])
    except HTTPException as exc:
        return f"Cannot read this organization: {exc.detail}"
    except Exception:
        logger.exception("Org scope check failed for %s", org_id)
        return "Could not check the organization; try again."
    org_team_filter = {"orgId": {"$in": [org_oid, str(org_oid)]}}
    org_receipt_filter = {"orgID": {"$in": [org_oid, str(org_oid)]}}
    teams = await mongo.read_many(COLLECTION_NAME, org_team_filter)
    receipts = await mongo.read_many(RECEIPTS_COLLECTION, org_receipt_filter)
    return {"org_oid": org_oid, "teams": teams, "receipts": receipts}


def _receipt_date(doc: dict) -> str | None:
    meta = _receipt_metadata(doc)
    source = doc.get("createdFrom") or "google_drive"
    if source == "google_drive":
        return (meta.get("modifiedTime") or "")[:10] or None
    created = doc.get("createdAt")
    return created.strftime("%Y-%m-%d") if hasattr(created, "strftime") else None


def _duplicate_label(state: dict | None) -> str | None:
    if not state:
        return None
    if state.get("excluded"):
        return "Confirmed"
    status = state.get("status")
    if status == "pending":
        return "Needs review"
    if status == "dismissed":
        return "Not a duplicate"
    return None


def _reimbursement_label(link: dict | None) -> str | None:
    if not link:
        return None
    return link.get("name") or link.get("status")


def _amount(doc: dict):
    """Amount for export: None marks a Drive receipt with an unset
    (zero) amount; local uploads keep their explicit 0."""
    amount = doc.get("receiptAmount") or 0.0
    source = doc.get("createdFrom") or "google_drive"
    if source != "local_upload" and not amount:
        return None
    return amount


def _team_name(doc: dict, team_names: dict) -> str:
    return team_names.get(str(doc.get("departmentID")), "")


@tool_handler
async def generate_report(ctx: dict, args: dict) -> str:
    scope = await _org_scope(ctx)
    if isinstance(scope, str):
        return scope
    teams, receipts = scope["teams"], scope["receipts"]
    if not teams:
        return "There are no teams in this organization yet."
    kind = args.get("kind")
    as_data = bool(args.get("as_data"))

    if kind == "budget_overview":
        dupes = annotate(receipts)
        team_names = {str(t["_id"]): t.get("name") or t.get("team_name") or "" for t in teams}
        spent: dict[str, float] = {}
        counts: dict[str, int] = {}
        for doc in receipts:
            team_id = str(doc.get("departmentID"))
            counts[team_id] = counts.get(team_id, 0) + 1
            state = dupes.get(receipt_key(doc)) or {}
            if state.get("excluded"):
                continue
            amount = _amount(doc) or 0.0
            spent[team_id] = spent.get(team_id, 0.0) + amount
        rows = []
        for team in teams:
            team_id = str(team["_id"])
            budget = team.get("budget") or 0
            used = spent.get(team_id, 0.0)
            rows.append(
                [
                    team_names[team_id],
                    budget,
                    round(used, 2),
                    round(budget - used, 2),
                    counts.get(team_id, 0),
                ]
            )
        if as_data:
            return json.dumps(
                {
                    "columns": ["Team", "Budget", "Spent", "Remaining", "Receipts"],
                    "rows": rows,
                }
            )
        return _add_file(
            ctx,
            "Budget overview",
            [
                {
                    "name": "Budget overview",
                    "columns": ["Team", "Budget", "Spent", "Remaining", "Receipts"],
                    "rows": rows,
                    "money_columns": ["Budget", "Spent", "Remaining"],
                }
            ],
            ai_made=False,
            kind="report",
        )

    if kind != "team_receipts":
        return "Not created: unknown report kind."

    team_name = (args.get("team_name") or "").strip()
    team_names = {str(t["_id"]): t.get("name") or t.get("team_name") or "" for t in teams}
    if team_name:
        target = next(
            (t for t in teams if (t.get("name") or "").lower() == team_name.lower()),
            None,
        )
        if target is None:
            listing = ", ".join(team_names.values())
            return (
                f"No team named '{team_name}' in your organization. "
                f"Your teams: {listing}. Leave team_name empty for every team."
            )
        teams = [target]

    dupes = annotate(receipts)
    links = await receipt_links(
        ctx["mongo"], [receipt_key(doc) for doc in receipts]
    )

    single = len(teams) == 1
    columns = (
        ["Date", "Receipt", "Label", "Notes", "Source", "Amount", "Reimbursement", "Duplicate"]
        if single
        else ["Team", "Date", "Receipt", "Label", "Notes", "Source", "Amount", "Reimbursement", "Duplicate"]
    )

    def receipt_row(doc: dict) -> list:
        row = []
        if not single:
            row.append(_team_name(doc, team_names))
        row.extend(
            [
                _receipt_date(doc),
                doc.get("receiptName") or "",
                doc.get("label"),
                doc.get("description"),
                "Local upload"
                if (doc.get("createdFrom") or "google_drive") == "local_upload"
                else "Google Drive",
                _amount(doc),
                _reimbursement_label(links.get(receipt_key(doc))),
                _duplicate_label(dupes.get(receipt_key(doc))),
            ]
        )
        return row

    main_rows: list[list] = []
    excluded_rows: list[list] = []
    for team in teams:
        team_id = str(team["_id"])
        team_receipts = [d for d in receipts if str(d.get("departmentID")) == team_id]
        team_receipts.sort(
            key=lambda d: (_receipt_date(d) is None, _receipt_date(d) or ""),
            reverse=True,
        )
        for doc in team_receipts:
            state = dupes.get(receipt_key(doc)) or {}
            if state.get("excluded"):
                excluded_rows.append(receipt_row(doc))
            else:
                main_rows.append(receipt_row(doc))

    if not receipts:
        if single:
            return f"{team_names[str(teams[0]['_id'])]} has no receipts yet."
        return "There are no receipts in this organization yet."

    if as_data:
        return json.dumps(
            {
                "columns": columns,
                "rows": [*main_rows, *excluded_rows],
            }
        )

    sheets = [
        {
            "name": "Receipts",
            "columns": columns,
            "rows": main_rows,
            "money_columns": ["Amount"],
            "date_columns": ["Date"],
        }
    ]
    if excluded_rows:
        sheets.append(
            {
                "name": "Excluded duplicates",
                "columns": columns,
                "rows": excluded_rows,
                "money_columns": ["Amount"],
                "date_columns": ["Date"],
            }
        )
    title = (
        f"{team_names[str(teams[0]['_id'])]} receipts"
        if single
        else "All team receipts"
    )
    return _add_file(ctx, title, sheets, ai_made=False, kind="report")


@tool_handler
async def generate_spreadsheet(ctx: dict, args: dict) -> str:
    try:
        parsed = GenerateSpreadsheetArgs.model_validate(args)
    except Exception as exc:
        return f"Not created: {exc}"
    sheets = [
        {
            "name": sheet.name,
            "columns": sheet.columns,
            "rows": sheet.rows,
            "money_columns": sheet.money_columns,
            "date_columns": sheet.date_columns,
        }
        for sheet in parsed.sheets
    ]
    return _add_file(ctx, parsed.title, sheets, ai_made=True, kind="ai")
