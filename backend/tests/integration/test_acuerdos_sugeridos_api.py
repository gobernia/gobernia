"""POST /pm/compromisos/{id}/decision: el dueño acepta (con ajustes) o descarta un acuerdo sugerido
por el Consejo, o regresa a las sugerencias uno descartado. Las sugerencias no son compromisos:
no salen en la lista ni se pueden reportar por su enlace."""
import uuid
from datetime import date
from unittest.mock import AsyncMock, MagicMock

import pytest
from httpx import ASGITransport, AsyncClient

from app.core.dependencies import get_current_user_id, get_db
from app.main import app
from app.models.compromiso import Compromiso
from app.services.governance.acuerdos import source_de_sugerencia

USER = "user_test_acuerdos"


def _sugerido(status="sugerido", user_id=USER):
    a = {"texto": "Aprobar política de crédito", "responsable_sugerido": "Finanzas",
         "fecha_sugerida": "2026-12-15", "situacion": "Cartera a 74 días.",
         "por_que": "Nadie autoriza el crédito.", "busca": "Bajar a 60 días."}
    return Compromiso(user_id=user_id, descripcion=a["texto"], status=status, token=uuid.uuid4().hex,
                      avances=[], responsable_nombre="Finanzas", fecha_compromiso=date(2026, 12, 15),
                      prioridad="alta", source=source_de_sugerencia("bs-1", a), racional=a["por_que"])


async def _post(c: Compromiso | None, body: dict):
    res = MagicMock()
    res.scalar_one_or_none.return_value = c
    db = AsyncMock()
    db.execute = AsyncMock(return_value=res)

    async def _db():
        yield db

    async def _user():
        return USER

    app.dependency_overrides[get_db] = _db
    app.dependency_overrides[get_current_user_id] = _user
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            return await client.post(f"/api/v1/pm/compromisos/{uuid.uuid4()}/decision", json=body)
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_aceptar_tal_cual():
    c = _sugerido()
    r = await _post(c, {"decision": "aceptado"})
    assert r.status_code == 200
    d = r.json()
    assert d["decision"] == "aceptado" and d["status"] == "abierto" and c.status == "abierto"
    assert d["texto"] == "Aprobar política de crédito"
    assert d["sugerencia"]["situacion"] == "Cartera a 74 días."
    assert c.source["decision"]["estado"] == "aceptado" and c.source["decision"]["editado"] is False


@pytest.mark.asyncio
async def test_ajustar_y_aceptar():
    c = _sugerido()
    r = await _post(c, {"decision": "aceptado", "descripcion": "Aprobar política de crédito a 45 días",
                        "responsable_nombre": "Laura Pérez", "responsable_email": "laura@acme.mx",
                        "fecha_compromiso": "2026-12-20", "prioridad": "media"})
    assert r.status_code == 200
    d = r.json()
    assert d["texto"] == "Aprobar política de crédito a 45 días"
    assert d["texto_sugerido"] == "Aprobar política de crédito"  # lo que propuso el Consejo, intacto
    assert (d["responsable_nombre"], d["responsable_email"]) == ("Laura Pérez", "laura@acme.mx")
    assert d["fecha_compromiso"] == "2026-12-20" and d["prioridad"] == "media"
    assert d["responsable_sugerido"] == "Finanzas" and c.source["decision"]["editado"] is True


@pytest.mark.asyncio
async def test_descartar_y_volver_a_considerar():
    c = _sugerido()
    r = await _post(c, {"decision": "descartado"})
    assert r.status_code == 200 and r.json()["decision"] == "descartado" and c.status == "descartado"
    r = await _post(c, {"decision": "pendiente"})
    assert r.status_code == 200 and r.json()["decision"] == "pendiente" and c.status == "sugerido"


@pytest.mark.asyncio
async def test_no_se_decide_dos_veces():
    assert (await _post(_sugerido("abierto"), {"decision": "descartado"})).status_code == 409
    assert (await _post(_sugerido("abierto"), {"decision": "aceptado"})).status_code == 409
    assert (await _post(_sugerido("sugerido"), {"decision": "pendiente"})).status_code == 409


@pytest.mark.asyncio
async def test_acuerdo_ajeno_o_inexistente():
    assert (await _post(_sugerido(user_id="otro"), {"decision": "aceptado"})).status_code == 404
    assert (await _post(None, {"decision": "aceptado"})).status_code == 404


@pytest.mark.asyncio
async def test_fecha_o_decision_invalidas():
    assert (await _post(_sugerido(), {"decision": "aceptado", "fecha_compromiso": "mañana"})).status_code == 422
    assert (await _post(_sugerido(), {"decision": "quizas"})).status_code == 422


@pytest.mark.asyncio
async def test_una_sugerencia_no_se_ve_por_su_enlace():
    c = _sugerido()
    res = MagicMock()
    res.scalar_one_or_none.return_value = c
    db = AsyncMock()
    db.execute = AsyncMock(return_value=res)

    async def _db():
        yield db

    app.dependency_overrides[get_db] = _db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            assert (await client.get(f"/api/v1/pm/c/{c.token}")).status_code == 404
            r = await client.post(f"/api/v1/pm/c/{c.token}/avance", json={"pct": 50})
            assert r.status_code == 404
    finally:
        app.dependency_overrides.clear()
