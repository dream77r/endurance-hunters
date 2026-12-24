"""AI coach must not store the same athlete fact twice."""

import importlib.util
from pathlib import Path
from types import SimpleNamespace
from uuid import UUID, uuid4

from sqlalchemy import create_engine, text
from sqlalchemy.orm import Session
from test_migration_0005 import run_alembic

from endurance_api.services import ai_coach_llm as llm
from endurance_api.services import athlete_facts

FACTS = "/api/v1/athlete-facts"
SIX_DAYS = "Готов тренироваться 6 дней в неделю; пн — выходной."
SIX_DAYS_REPEAT = "готов тренироваться 6 дней в неделю, пн — выходной"
FIVE_DAYS = "Готов тренироваться 5 дней в неделю; пн и пт — выходные."


def test_is_duplicate_fact_ignores_case_punctuation_and_order():
    dup = athlete_facts.is_duplicate_fact
    assert dup(
        "Сейчас основной вид спорта — велосипед; в перспективе триатлон.",
        "Основной вид спорта сейчас — велосипед, в перспективе триатлон",
    )
    assert dup(
        "Готов тренироваться 6 дней в неделю; понедельник — выходной (вт-вс).",
        "готов тренироваться 6 дней в неделю, понедельник — выходной (вт–вс)",
    )
    assert dup("Берёг колено", "берег  колено!")


def test_is_duplicate_fact_keeps_different_meaning_apart():
    dup = athlete_facts.is_duplicate_fact
    assert not dup("Тренировки только до 7 утра по будням", "Тренировки только до 8 утра по будням")
    assert not dup("Можно бегать по выходным в парке", "Нельзя бегать по выходным в парке")
    assert not dup("Планировать бег по выходным", "Не планировать бег по выходным")
    assert not dup(
        "Тренировки только до 7 утра по будням", "Тренировки только до 7 утра по выходным"
    )
    assert not dup("Длинная тренировка 6км", "Длинная тренировка 8км")
    assert not dup("Бег 5 км, плавание 1 км", "Плавание 5 км, бег 1 км")
    assert not dup(
        "Цель на ближайшие 2–3 месяца: набрать общую выносливость",
        "Цель на 2–3 месяца: общая выносливость",
    )
    assert not dup("", "")
    assert not dup("Берегу колено", "Маленький ребёнок дома")


def _save(db, owner, category, content):
    return llm.run_coach_tool(
        db, owner, "save_athlete_fact", {"category": category, "content": content}, []
    )


def _update(db, owner, category, old_content, content):
    return llm.run_coach_tool(
        db,
        owner,
        "update_athlete_fact",
        {"category": category, "old_content": old_content, "content": content},
        [],
    )


def test_coach_tool_dedupes_and_updates_facts(client, signup, database):
    owner_id, alice = signup("facts-dedup-alice")
    bob_id, bob = signup("facts-dedup-bob")
    owner, other = UUID(owner_id), UUID(bob_id)
    with Session(database) as db:
        first = _save(db, owner, "schedule", SIX_DAYS)
        repeat = _save(db, owner, "schedule", SIX_DAYS_REPEAT)
        other_category = _save(db, owner, "training", SIX_DAYS_REPEAT)
        other_owner = _save(db, other, "schedule", SIX_DAYS)
        db.commit()
    assert "duplicate" not in first
    assert repeat["duplicate"] is True and repeat["id"] == first["id"]
    assert other_category["id"] != first["id"]
    assert other_owner["id"] != first["id"] and "duplicate" not in other_owner

    with Session(database) as db:
        assert "error" in _update(db, owner, "schedule", "Совсем другой факт", "x")
        assert "error" in _update(db, owner, "schedule", "Готов тренироваться", "x")
        updated = _update(db, owner, "schedule", SIX_DAYS_REPEAT, FIVE_DAYS)
        db.commit()
    assert updated["id"] == first["id"] and updated["content"] == FIVE_DAYS

    with Session(database) as db:
        second = _save(db, owner, "schedule", "Пн — выходной")
        merged = _update(db, owner, "schedule", "Пн — выходной", FIVE_DAYS)
        db.commit()
    assert merged["duplicate"] is True and merged["id"] == first["id"]

    alice_facts = client.get(FACTS, headers=alice).json()["facts"]
    bob_facts = client.get(FACTS, headers=bob).json()["facts"]
    assert sorted(item["content"] for item in alice_facts) == sorted([FIVE_DAYS, SIX_DAYS_REPEAT])
    assert second["id"] not in {item["id"] for item in alice_facts}
    assert [item["content"] for item in bob_facts] == [SIX_DAYS]

    hidden = client.post(
        FACTS,
        headers=alice,
        json={"category": "health", "content": "Берегу левое колено", "active": False},
    ).json()
    with Session(database) as db:
        again = _save(db, owner, "health", "берегу левое колено")
        assert "error" in _update(db, owner, "health", "Берегу левое колено", "Колено зажило")
        db.commit()
    assert again["id"] == hidden["id"] and again["active"] is False and again["note"]


def _load_migration():
    path = (
        Path(__file__).resolve().parents[1]
        / "alembic"
        / "versions"
        / "0032_dedupe_athlete_facts.py"
    )
    spec = importlib.util.spec_from_file_location("dedupe_migration", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_duplicate_ids_keeps_earliest_active_copy():
    migration = _load_migration()
    alice, bob = uuid4(), uuid4()

    def row(owner, category, content, active=True):
        return SimpleNamespace(
            id=uuid4(), owner_id=owner, category=category, content=content, active=active
        )

    hidden_first = row(alice, "training", "Основной вид спорта сейчас — велосипед.", False)
    active_copy = row(alice, "training", "Сейчас основной вид спорта — велосипед")
    later_copy = row(alice, "training", "сейчас основной вид спорта: велосипед")
    other_category = row(alice, "schedule", "Сейчас основной вид спорта — велосипед")
    other_owner = row(bob, "training", "Сейчас основной вид спорта — велосипед")
    rephrased = row(alice, "training", "Сейчас главный вид спорта — велосипед")
    swapped_a = row(alice, "training", "Бег 5 км, плавание 1 км")
    swapped_b = row(alice, "training", "Плавание 5 км, бег 1 км")
    rows = [
        hidden_first,
        active_copy,
        later_copy,
        other_category,
        other_owner,
        rephrased,
        swapped_a,
        swapped_b,
    ]

    assert set(migration.duplicate_ids(rows)) == {hidden_first.id, later_copy.id}


def test_migration_0032_removes_duplicates_in_postgres(database):
    name = "eh_mig32_" + uuid4().hex
    admin = create_engine(database.url.set(database="postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as db:
        db.execute(text(f'CREATE DATABASE "{name}"'))
    engine = create_engine(database.url.set(database=name), hide_parameters=True)
    url = engine.url.render_as_string(hide_password=False)
    insert = text(
        "INSERT INTO athlete_facts(owner_id,category,content,active,created_at) "
        "VALUES (:owner,:category,:content,:active,now() + make_interval(secs => :n)) "
        "RETURNING id"
    )
    try:
        run_alembic(url, "upgrade", "0031")
        with engine.begin() as db:
            owners = [
                db.scalar(
                    text("INSERT INTO users(email,password_hash) VALUES (:e,'t') RETURNING id"),
                    {"e": f"mig32-{i}@example.org"},
                )
                for i in range(2)
            ]
            facts = [
                (owners[0], "schedule", SIX_DAYS, False),
                (owners[0], "schedule", SIX_DAYS_REPEAT, True),
                (owners[0], "schedule", SIX_DAYS, True),
                (owners[0], "training", SIX_DAYS, True),
                (owners[1], "schedule", SIX_DAYS, True),
                (owners[0], "schedule", "Бег 5 км, плавание 1 км", True),
                (owners[0], "schedule", "Плавание 5 км, бег 1 км", True),
            ]
            ids = [
                db.scalar(
                    insert,
                    {"owner": o, "category": c, "content": t, "active": a, "n": n},
                )
                for n, (o, c, t, a) in enumerate(facts)
            ]
        run_alembic(url, "upgrade", "0032")
        with engine.connect() as db:
            left = set(db.scalars(text("SELECT id FROM athlete_facts")).all())
        assert left == {ids[1], ids[3], ids[4], ids[5], ids[6]}
        run_alembic(url, "downgrade", "0031")
        run_alembic(url, "upgrade", "0032")
        with engine.connect() as db:
            assert db.scalar(text("SELECT count(*) FROM athlete_facts")) == 5
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE "{name}" WITH (FORCE)'))
        admin.dispose()
