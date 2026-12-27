"""Stateless Streamable HTTP (JSON responses) and newline-delimited stdio MCP."""

import json
import os
import sys
from collections.abc import Mapping
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import JSONResponse, Response
from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from endurance_api.core.config import database_url
from endurance_api.core.db import DB
from endurance_api.mcp_server.tools import TOOLS, invoke
from endurance_api.models.api_tokens import ApiToken
from endurance_api.services.planning import GuardrailBlocked
from endurance_api.services.scoped_tokens import Scoped, authenticate

VERSIONS = ("2025-11-25", "2025-06-18", "2025-03-26")
router = APIRouter()

TITLES = {
    "get_state_window": "Review daily recovery",
    "get_training_history": "Read training history",
    "get_methodology_guide": "Review training plans and methods",
    "propose_plan_diff": "Save a training plan proposal",
}


def tool_descriptor(name: str) -> dict[str, Any]:
    scope, description, schema = TOOLS[name]
    read_only = scope.startswith("read:")
    return {
        "name": name,
        "title": TITLES[name],
        "description": description,
        "inputSchema": schema,
        "annotations": {
            "title": TITLES[name],
            "readOnlyHint": read_only,
            # The only write appends a proposal. Applying it requires separate approval.
            "destructiveHint": False,
            "openWorldHint": False,
            "idempotentHint": read_only,
        },
        "_meta": {"securitySchemes": [{"type": "oauth2", "scopes": [scope]}]},
    }


def error(identifier, code: int, message: str, data: object = None):
    detail = {"code": code, "message": message}
    if data is not None:
        detail["data"] = data
    return {"jsonrpc": "2.0", "id": identifier, "error": detail}


def dispatch(
    db: Session, token: ApiToken, msg: Any
) -> tuple[int, dict | None, Mapping[str, str] | None]:
    if (
        not isinstance(msg, dict)
        or msg.get("jsonrpc") != "2.0"
        or not isinstance(msg.get("method"), str)
    ):
        return 400, error(None, -32600, "Invalid request"), None
    identifier, method, params = msg.get("id"), msg["method"], msg.get("params", {})
    if "id" not in msg and method.startswith("notifications/"):
        return 202, None, None
    if type(identifier) not in (str, int):
        return 400, error(None, -32600, "Invalid request id"), None
    if not isinstance(params, dict):
        return 422, error(identifier, -32602, "Invalid parameters"), None
    if method == "initialize":
        version = params.get("protocolVersion")
        result = {
            "protocolVersion": version if version in VERSIONS else VERSIONS[0],
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "endurance-hunters", "version": "0.1"},
        }
    elif method == "ping":
        result = {}
    elif method == "tools/list":
        result = {
            "tools": [
                tool_descriptor(name)
                for name, (scope, _, _) in TOOLS.items()
                if scope in token.scopes
            ]
        }
    elif method == "tools/call":
        name = params.get("name")
        if not isinstance(name, str) or name not in TOOLS:
            return 422, error(identifier, -32602, "Unknown tool"), None
        try:
            payload = invoke(db, token, name, params.get("arguments", {}))
        except HTTPException as exc:
            return exc.status_code, error(identifier, -32003, exc.detail), exc.headers
        except GuardrailBlocked as exc:
            return (
                409,
                error(identifier, -32009, "Guardrail blocked", [v.code for v in exc.violations]),
                None,
            )
        except (ValueError, OverflowError):
            return 422, error(identifier, -32602, "Invalid tool arguments"), None
        result = {
            "content": [{"type": "text", "text": json.dumps(payload, ensure_ascii=False)}],
            "structuredContent": payload,
        }
    else:
        return 200, error(identifier, -32601, "Method not found"), None
    return 200, {"jsonrpc": "2.0", "id": identifier, "result": result}, None


def check_origin(request: Request) -> None:
    if request.headers.get("origin") not in (None, request.app.state.settings.origin.rstrip("/")):
        raise HTTPException(403, "Invalid origin")


@router.get("/api/mcp", dependencies=[Depends(check_origin)])
def listen(token: Scoped):
    raise HTTPException(405, "Server uses JSON responses to POST", headers={"Allow": "POST"})


async def message(request: Request):
    try:
        return await request.json()
    except ValueError:
        return None


@router.post("/api/mcp", dependencies=[Depends(check_origin)])
def http(request: Request, token: Scoped, db: DB, msg: Annotated[Any, Depends(message)]):
    if request.headers.get("MCP-Protocol-Version", VERSIONS[0]) not in VERSIONS:
        raise HTTPException(400, "Unsupported protocol version")
    if msg is None:
        return JSONResponse(error(None, -32700, "Parse error"), status_code=400)
    status, result, headers = dispatch(db, token, msg)
    if result is None:
        return Response(status_code=status)
    return JSONResponse(result, status_code=status, headers=headers)


def stdio() -> None:
    engine = create_engine(database_url(), hide_parameters=True)
    try:
        for line in sys.stdin:
            identifier = None
            try:
                msg = json.loads(line)
                identifier = msg.get("id") if isinstance(msg, dict) else None
                with Session(engine) as db, db.begin():
                    token = authenticate(db, os.environ.get("ENDURANCE_API_TOKEN"))
                    _, response, _ = dispatch(db, token, msg)
            except ValueError:
                response = error(None, -32700, "Parse error")
            except HTTPException:
                response = error(identifier, -32001, "Invalid credentials")
            except Exception:
                response = error(identifier, -32603, "Internal error")
            if response is not None:
                print(json.dumps(response, ensure_ascii=False), flush=True)
    finally:
        engine.dispose()


if __name__ == "__main__":
    stdio()
