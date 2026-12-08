"""POST /onboarding/todd/planeacion: el dueño sube su planeación estratégica en la entrevista. Se lee
una vez y su resumen queda en el expediente de la empresa (memory_buffer), fuera del de Todd; si no
es una planeación, no se guarda. Cerrar la entrevista no la borra."""
from unittest.mock import AsyncMock, MagicMock

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.dependencies import get_current_user_id, get_db
from app.main import app
from app.models.document import Document
from app.services.ai import planeacion as pl

USER = "user_test_planeacion"
_PLAN = pl.parse_planeacion({"es_planeacion": True, "que_es": "Planeación 2026", "resumen": "Crecer.",
                             "objetivos": [{"objetivo": "Crecer 30%"}], "vacios": []})


def _db(onb):
    res = MagicMock()
    res.scalars.return_value.first.return_value = onb
    db = AsyncMock()
    db.execute = AsyncMock(return_value=res)
    db.add = MagicMock()
    return db


async def _subir(db, nombre="plan.pdf", contenido=b"%PDF-1.4 plan"):
    async def _dep():
        yield db

    async def _user():
        return USER
    app.dependency_overrides[get_db] = _dep
    app.dependency_overrides[get_current_user_id] = _user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            return await c.post("/api/v1/onboarding/todd/planeacion",
                                files={"file": (nombre, contenido, "application/pdf")})
    finally:
        app.dependency_overrides.clear()


@pytest.fixture
def subidas(monkeypatch):
    guardados = []

    async def fake_upload(contenido, key):
        guardados.append(key)
    monkeypatch.setattr("app.api.v1.todd.router.upload_to_storage", fake_upload)
    return guardados


@pytest.mark.asyncio
async def test_sube_y_guarda_el_resumen(monkeypatch, subidas):
    monkeypatch.setattr(pl, "extraer_planeacion", lambda contenido, archivo: dict(_PLAN))
    onb = MagicMock()
    onb.memory_buffer = {"company": {"name": "Agro"}, "documents": [{"filename": "edo.pdf"}]}
    db = _db(onb)
    r = await _subir(db)
    assert r.status_code == 200
    assert r.json() == {"archivo": "plan.pdf", "resumen": "Crecer.", "objetivos": 1}
    plan = onb.memory_buffer[pl.CLAVE]
    assert plan["archivo"] == "plan.pdf" and plan["objetivos"][0]["objetivo"] == "Crecer 30%"
    assert onb.memory_buffer["company"] == {"name": "Agro"}  # lo demás del expediente, intacto
    assert [d["filename"] for d in onb.memory_buffer["documents"]] == ["edo.pdf", "plan.pdf"]
    doc = next(a.args[0] for a in db.add.call_args_list if isinstance(a.args[0], Document))
    assert doc.document_type == "planeacion_estrategica" and doc.agent_insights[pl.CLAVE]["resumen"] == "Crecer."
    assert len(subidas) == 1


@pytest.mark.asyncio
async def test_si_no_es_una_planeacion_no_se_guarda(monkeypatch, subidas):
    monkeypatch.setattr(pl, "extraer_planeacion",
                        lambda c, a: {**_PLAN, "es_planeacion": False, "que_es": "Un currículum"})
    onb = MagicMock()
    onb.memory_buffer = {}
    r = await _subir(_db(onb))
    assert r.status_code == 422
    assert "Esto parece ser un currículum, no una planeación estratégica" in r.json()["detail"]
    assert subidas == [] and pl.CLAVE not in onb.memory_buffer


@pytest.mark.asyncio
async def test_formato_que_no_se_lee(subidas):
    r = await _subir(_db(MagicMock()), nombre="plan.xls")
    assert r.status_code == 400 and "PDF" in r.json()["detail"]


@pytest.mark.asyncio
async def test_si_la_ia_falla(monkeypatch, subidas):
    def falla(c, a):
        raise RuntimeError("caída")
    monkeypatch.setattr(pl, "extraer_planeacion", falla)
    r = await _subir(_db(MagicMock()))
    assert r.status_code == 502 and subidas == []


@pytest.mark.asyncio
async def test_sin_expediente_todavia_se_crea(monkeypatch, subidas):
    monkeypatch.setattr(pl, "extraer_planeacion", lambda c, a: dict(_PLAN))
    db = _db(None)
    r = await _subir(db)
    assert r.status_code == 200
    from app.models.onboarding_session import OnboardingSession
    onb = next(a.args[0] for a in db.add.call_args_list if isinstance(a.args[0], OnboardingSession))
    assert onb.memory_buffer[pl.CLAVE]["archivo"] == "plan.pdf"


@pytest.mark.asyncio
async def test_cerrar_la_entrevista_conserva_la_planeacion(monkeypatch):
    sess = MagicMock()
    sess.state = {"company": {"name": "Agro"}, "areas_cubiertas": []}
    onb = MagicMock()
    onb.memory_buffer = {"company": {"name": "viejo"}, pl.CLAVE: {"archivo": "plan.pdf"},
                         "documents": [{"filename": "plan.pdf"}]}
    r1 = MagicMock(); r1.scalar_one_or_none.return_value = sess
    r2 = MagicMock(); r2.scalars.return_value.first.return_value = onb
    r3 = MagicMock(); r3.scalars.return_value.first.return_value = None
    db = AsyncMock(); db.execute = AsyncMock(side_effect=[r1, r2, r3]); db.add = MagicMock()
    monkeypatch.setattr("app.tasks.diagnostico_tasks.generate_diagnostico_task",
                        MagicMock(delay=lambda diag_id: None))

    async def _dep():
        yield db

    async def _user():
        return USER
    app.dependency_overrides[get_db] = _dep
    app.dependency_overrides[get_current_user_id] = _user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            r = await c.post("/api/v1/onboarding/todd/close")
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 200
    assert onb.memory_buffer["company"] == {"name": "Agro"}
    assert onb.memory_buffer[pl.CLAVE] == {"archivo": "plan.pdf"}
    assert onb.memory_buffer["documents"] == [{"filename": "plan.pdf"}]


@pytest.mark.asyncio
async def test_el_turno_guarda_que_todd_ofrecio_el_boton(monkeypatch):
    from app.models.todd_session import ToddSession
    sess = ToddSession(user_id=USER, status="active", messages=[], state={})
    r1 = MagicMock(); r1.scalar_one_or_none.return_value = sess
    r2 = MagicMock(); r2.scalars.return_value.first.return_value = None  # sin planeación aún
    db = AsyncMock(); db.execute = AsyncMock(side_effect=[r1, r2])
    vistos = {}

    def turno(messages, state=None, planeacion="no-llegó"):
        vistos["planeacion"] = planeacion
        return {"message": "¿Me la compartes?", "options": None, "input": "text", "state": {"a": 1},
                "done": False, "subir_planeacion": True}
    monkeypatch.setattr("app.api.v1.todd.router.run_todd_turn", turno)

    async def _dep():
        yield db

    async def _user():
        return USER
    app.dependency_overrides[get_db] = _dep
    app.dependency_overrides[get_current_user_id] = _user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as c:
            r = await c.post("/api/v1/onboarding/todd/turn", json={"answer": "Sí"})
    finally:
        app.dependency_overrides.clear()
    assert r.status_code == 200 and r.json()["subir_planeacion"] is True
    assert vistos["planeacion"] is None
    assert sess.messages[-1] == {"role": "todd", "text": "¿Me la compartes?", "options": None, "subir_planeacion": True}
