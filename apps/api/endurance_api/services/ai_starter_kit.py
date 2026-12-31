"""Owner-only context shared by the methodology tool and the localized starter kit."""

import json
import shlex
from dataclasses import asdict
from datetime import date, timedelta
from typing import cast, get_args
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.planning import MacroCycle, MesoBlock, PlannedWorkout
from endurance_api.services import guardrails, knowledge, planning
from endurance_api.services import methodology_catalog as catalog

STDIO_ARGS = ("run", "--no-sync", "python", "-m", "endurance_api.mcp_server.server")


def native_client_configs(endpoint: str, locale: catalog.Locale = "ru"):
    table = "[mcp_servers.endurance]\n"
    stdio_env = {
        "PYTHONPATH": "apps/api",
        "ENDURANCE_API_TOKEN": "${ENDURANCE_API_TOKEN}",
        "DATABASE_URL": "${DATABASE_URL}",
    }
    claude_steps = (
        [
            "Откройте Claude Desktop → Settings → Connectors → Add custom connector.",
            f"Назовите подключение «Endurance Hunters» и вставьте URL {endpoint}.",
            (
                "Нажмите Connect и подтвердите доступ в браузере "
                "(активная сессия, Email, Passkey или Telegram)."
            ),
        ]
        if locale == "ru"
        else [
            "Open Claude Desktop → Settings → Connectors → Add custom connector.",
            f"Name the connector 'Endurance Hunters' and enter the URL {endpoint}.",
            (
                "Click Connect and approve access in the browser "
                "(active session, Email, Passkey, or Telegram)."
            ),
        ]
    )
    local = {
        "type": "local",
        "command": ["uv", *STDIO_ARGS],
        "environment": {
            "PYTHONPATH": "apps/api",
            "ENDURANCE_API_TOKEN": "{env:ENDURANCE_API_TOKEN}",
            "DATABASE_URL": "{env:DATABASE_URL}",
        },
    }
    stdio_mcp_servers = {
        "mcpServers": {
            "endurance": {
                "command": "uv",
                "args": list(STDIO_ARGS),
                "env": stdio_env,
            }
        }
    }
    return {
        "claude_desktop": {
            "custom_connector": {
                "name": "Endurance Hunters",
                "remote_mcp_url": endpoint,
                "auth": "oauth2_pkce",
                "steps": claude_steps,
            },
            "claude_desktop_config_json": stdio_mcp_servers,
        },
        "cursor": {
            "http": {"mcpServers": {"endurance": {"url": endpoint}}},
            "stdio": stdio_mcp_servers,
        },
        "codex": {
            "http": table + f"url = {json.dumps(endpoint, ensure_ascii=False)}\n",
            "stdio": (
                f'{table}command = "uv"\n'
                f"args = {json.dumps(STDIO_ARGS)}\n"
                'env_vars = ["ENDURANCE_API_TOKEN", "DATABASE_URL"]\n'
                'env = { PYTHONPATH = "apps/api" }\n'
            ),
        },
        "opencode": {
            "http": {"mcp": {"servers": {"endurance": {"type": "remote", "url": endpoint}}}},
            "stdio": {"mcp": {"servers": {"endurance": local}}},
        },
    }


def guide(
    db: Session,
    owner: UUID,
    locale: catalog.Locale,
    *,
    day: date | None = None,
    from_date: date | None = None,
    to_date: date | None = None,
    plan_id: UUID | None = None,
    topic: knowledge.Topic | None = None,
    discipline: knowledge.Discipline | None = None,
    level: knowledge.Level | None = None,
):
    today = day or date.today()
    all_plans = planning.list_plans(db, owner)
    plan: MacroCycle | None = None
    if plan_id is not None:
        plan = next((p for p in all_plans if p.id == plan_id), None)
    if plan is None:
        plan = db.scalar(
            select(MacroCycle)
            .where(
                MacroCycle.owner_id == owner,
                MacroCycle.start_date <= today,
                MacroCycle.end_date >= today,
            )
            .order_by(MacroCycle.start_date.desc(), MacroCycle.id.desc())
            .limit(1)
        )
    if plan is None and all_plans:
        plan = all_plans[-1]
    experience = cast(catalog.Experience, plan.experience) if plan else catalog.BEGINNER_EXPERIENCE
    goal = cast(catalog.Goal, plan.goal) if plan else "endurance"
    navigation = catalog.navigator(experience, goal, locale)
    meso_blocks = (
        []
        if plan is None
        else list(
            db.scalars(
                select(MesoBlock)
                .where(MesoBlock.owner_id == owner, MesoBlock.plan_id == plan.id)
                .order_by(MesoBlock.position, MesoBlock.start_date, MesoBlock.id)
            ).all()
        )
    )
    workouts = (
        []
        if plan is None
        else db.scalars(
            select(PlannedWorkout)
            .where(
                PlannedWorkout.owner_id == owner,
                PlannedWorkout.plan_id == plan.id,
                PlannedWorkout.status == "planned",
                PlannedWorkout.scheduled_date >= today,
            )
            .order_by(PlannedWorkout.scheduled_date, PlannedWorkout.id)
            .limit(10)
        ).all()
    )
    window_start = from_date or (today - timedelta(days=7))
    window_end = to_date or (plan.end_date if plan else today + timedelta(days=28))
    planned_in_range = (
        []
        if plan is None
        else db.scalars(
            select(PlannedWorkout)
            .where(
                PlannedWorkout.owner_id == owner,
                PlannedWorkout.plan_id == plan.id,
                PlannedWorkout.scheduled_date >= window_start,
                PlannedWorkout.scheduled_date <= window_end,
            )
            .order_by(PlannedWorkout.scheduled_date, PlannedWorkout.id)
            .limit(60)
        ).all()
    )
    axes = (
        {
            "season_structure": plan.season_structure,
            "intensity_distribution": plan.intensity_distribution,
            "workout_focus": plan.workout_focus,
        }
        if plan
        else cast(dict[str, str], navigation["recommended"])
    )
    plan_level = knowledge.EXPERIENCE[experience]
    # A filter can narrow an existing plan's level, never upgrade a beginner.
    levels = get_args(knowledge.Level)
    if level is None or (plan and levels.index(level) > levels.index(plan_level)):
        level = plan_level
    navigation["science_cards"] = knowledge.search_knowledge(
        locale,
        level=level,
        discipline=discipline,
        sports=(w.sport for w in workouts),
        topic=topic,
        axes=tuple(axes.values()),
    )
    thresholds_obj = planning.thresholds_on(db, owner, today)
    thresholds_dict = asdict(thresholds_obj)
    target_prefs = thresholds_dict.pop("target_preferences")
    return {
        "has_active_plan": plan is not None,
        "reference_date": today.isoformat(),
        "experience": experience,
        "goal": goal,
        "plan": planning.plan_dict(plan) if plan else None,
        "all_plans": [planning.plan_dict(p) for p in all_plans],
        "meso_blocks": [
            {
                "id": str(b.id),
                "position": b.position,
                "name": b.name,
                "focus": b.focus,
                "start_date": b.start_date.isoformat(),
                "end_date": b.end_date.isoformat(),
            }
            for b in meso_blocks
        ],
        "axes": axes,
        "thresholds": thresholds_dict,
        "target_preferences": target_prefs,
        "methodology": navigation,
        "templates": catalog.template_catalog(locale),
        "weekly_load_jump_limit": guardrails.WEEKLY_LOAD_JUMP_LIMIT,
        "upcoming": [planning.workout_dict(w) for w in workouts],
        "planned_workouts": [planning.workout_dict(w) for w in planned_in_range],
    }


def starter_kit(db: Session, owner: UUID, locale: catalog.Locale, origin: str):
    profile = guide(db, owner, locale)
    facts = json.dumps(
        {k: profile[k] for k in ("has_active_plan", "experience", "goal", "axes", "thresholds")},
        ensure_ascii=False,
    )
    if locale == "ru":
        prompt = (
            "Ты тренер по выносливости. Профиль атлета: "
            + facts
            + ". При отсутствии плана уточни стаж и цель. Уточняй неизвестные пороги. "
            "Новичкам запрещены норвежский двойной порог и блоковая периодизация; "
            "не предлагай новичку шаблоны с min_level выше его опыта без явного предупреждения. "
            "Рост недельной нагрузки более 12% требует явного обоснования. "
            "Точный диапазон мощности (например, 150–170 Вт) сохраняй в workout_dsl "
            "как '150-170W', а зону (Z2) — как 'Z2' с расчётом от порогов атлета. "
            "Предлагай правки только через propose_plan_diff для подтверждения владельцем."
        )
        heading = "Работа с планом атлета"
    else:
        prompt = (
            "You are an endurance coach. Athlete profile: "
            + facts
            + ". If there is no plan, confirm experience and goal. Ask for missing thresholds. "
            "Beginners may not use Norwegian double threshold or block periodization; "
            "do not propose templates whose min_level exceeds the athlete's experience "
            "without a clear warning. "
            "A weekly load increase above 12% requires an explicit override reason. "
            "Keep an exact power range (e.g. 150-170 W) as '150-170W' in workout_dsl, "
            "and a requested zone (Z2) as 'Z2' resolved from the athlete's thresholds. "
            "Suggest edits only through propose_plan_diff for owner approval."
        )
        heading = "Working with the athlete’s plan"
    endpoint = origin + "/api/mcp"
    message = json.dumps(
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": {"name": "starter-kit", "version": "1"},
            },
        }
    )
    return {
        "locale": locale,
        "remote_mcp_url": endpoint,
        "profile": profile,
        "system_prompt": prompt,
        "skill_markdown": f"# {heading}\n\n{prompt}\n",
        "client_configs": native_client_configs(endpoint, locale),
        "mcpServers": {
            "endurance-http": {"type": "http", "url": endpoint},
            "endurance-stdio": {
                "type": "stdio",
                "command": "uv",
                "args": list(STDIO_ARGS),
                "env": {
                    "PYTHONPATH": "apps/api",
                    "ENDURANCE_API_TOKEN": "${ENDURANCE_API_TOKEN}",
                    "DATABASE_URL": "${DATABASE_URL}",
                },
            },
        },
        "verification_command": (
            "curl --fail-with-body -sS -H 'Content-Type: application/json' "
            "-H 'Accept: application/json, text/event-stream' "
            '-H "Authorization: Bearer ${ENDURANCE_API_TOKEN}" '
            + "--data "
            + shlex.quote(message)
            + " "
            + shlex.quote(endpoint)
        ),
    }
