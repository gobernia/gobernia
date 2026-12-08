"""Acuerdos SUGERIDOS del Consejo (pedido del socio de Gobernia, dic 2026): el Consejo propone cada
acuerdo con su explicación (qué se identificó, por qué se sugiere, qué busca mejorar) y el dueño
decide. Solo lo aceptado se vuelve acuerdo adoptado; lo descartado no se vuelve a sugerir igual."""
import re
import uuid
from datetime import date
from types import SimpleNamespace

from reportlab import rl_config

from app.models.compromiso import Compromiso
from app.services.ai.agents import deliberacion as dl
from app.services.governance import acuerdos as ac
from app.services.pdf.acta_pdf import build_acta_pdf

_SUG = {"situacion": "Cartera a 74 días.", "por_que": "Nadie autoriza el crédito.", "busca": "Bajar a 60 días."}


def _comp(status="sugerido", source=None, racional=None, **kw):
    return Compromiso(user_id="u1", descripcion=kw.pop("descripcion", "Aprobar política de crédito"),
                      status=status, token=uuid.uuid4().hex, avances=[], source=source,
                      racional=racional, prioridad="alta", **kw)


# ── El modelo de decisión ────────────────────────────────────────────────────────────────────

def test_decision_segun_el_estado():
    assert ac.decision(_comp("sugerido")) == "pendiente"
    assert ac.decision(_comp("descartado")) == "descartado"
    # Todo lo demás ya es adoptado, incluidos los acuerdos de antes de esta función.
    for status in ("abierto", "en_progreso", "completado", "cerrado"):
        assert ac.decision(_comp(status)) == "aceptado"


def test_acuerdo_dict_con_su_explicacion():
    a = {"texto": "Aprobar política de crédito", "responsable_sugerido": "Finanzas",
         "fecha_sugerida": "2026-12-15", "racional": "viejo", **_SUG}
    c = _comp(source=ac.source_de_sugerencia("bs-1", a), responsable_nombre="Finanzas",
              fecha_compromiso=date(2026, 12, 15))
    d = ac.acuerdo_dict(c)
    assert d["decision"] == "pendiente" and d["status"] == "sugerido"
    assert d["sugerencia"] == _SUG
    assert d["responsable_sugerido"] == "Finanzas" and d["fecha_sugerida"] == "2026-12-15"
    assert d["texto_sugerido"] == "Aprobar política de crédito"


def test_un_acuerdo_de_antes_usa_su_racional_como_el_porque():
    d = ac.acuerdo_dict(_comp("abierto", source={"board_session_id": "x"}, racional="Ordenar la caja."))
    assert d["decision"] == "aceptado"
    assert d["sugerencia"] == {"situacion": "", "por_que": "Ordenar la caja.", "busca": ""}


def test_la_decision_queda_anotada_sin_perder_la_sugerencia():
    src = ac.source_de_sugerencia("bs-1", {"texto": "x", **_SUG})
    nuevo = ac.con_decision(src, "aceptado", editado=True)
    assert nuevo is not src and "decision" not in src  # copia nueva: el JSONB sí se guarda
    assert nuevo["decision"]["estado"] == "aceptado" and nuevo["decision"]["editado"] is True
    assert nuevo["sugerencia"]["situacion"] == _SUG["situacion"]


# ── La deliberación: cada acuerdo con su explicación ─────────────────────────────────────────

def test_el_esquema_pide_la_explicacion_y_ya_no_el_racional():
    item = dl.DELIBERACION_TOOL["input_schema"]["properties"]["acuerdos"]["items"]
    assert {"situacion", "por_que", "busca"} <= set(item["required"])
    assert "racional" not in item["properties"]


def test_norm_acuerdo_guarda_la_explicacion():
    a = dl._norm_acuerdo({"texto": "Cerrar caja", "prioridad": "alta", "pilar": "Rentabilidad", **_SUG},
                         ["Rentabilidad"], 2026, 12)
    assert (a["situacion"], a["por_que"], a["busca"]) == (_SUG["situacion"], _SUG["por_que"], _SUG["busca"])
    assert a["racional"] == _SUG["por_que"]  # lo que se guarda en Compromiso.racional
    # Si el modelo aún manda `racional`, se toma como el «por qué».
    viejo = dl._norm_acuerdo({"texto": "x", "racional": "Porque sí."}, [], 2026, 12)
    assert viejo["por_que"] == "Porque sí." and viejo["situacion"] == ""


def test_el_fallback_tambien_trae_la_explicacion():
    out = dl._fallback({"CFO": {"recommendations": ["Renegociar deuda"]}}, None, 2026, 12)
    a = out["acuerdos"][0]
    assert a["por_que"] == "Recomendación del análisis de CFO." and a["racional"] == a["por_que"]


def test_los_descartados_van_al_prompt(monkeypatch):
    captured: dict = {}
    monkeypatch.setattr(dl.settings, "ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setattr(dl.anthropic, "Anthropic", lambda **k: object())
    payload = {"conclusion": "El Consejo concluye.", "avance_roadmap": "", "riesgos": [],
               "acuerdos": [{"texto": "Cerrar caja", "responsable_sugerido": "Finanzas",
                             "fecha_sugerida": "2026-12-20", "prioridad": "alta", "pilar": "", **_SUG}]}
    block = SimpleNamespace(type="tool_use", name="conclusion_consejo", input=payload)
    monkeypatch.setattr(dl, "_create_with_retry",
                        lambda *a, **k: captured.update(k) or SimpleNamespace(content=[block], stop_reason="tool_use"))
    out = dl.run_deliberacion({"CFO": {"summary": "s"}}, {}, None, {}, None, 2026, 12,
                              acuerdos_descartados="  - Contratar auditor externo")
    prompt = captured["messages"][0]["content"]
    assert "ACUERDOS QUE EL DUEÑO DESCARTÓ" in prompt and "Contratar auditor externo" in prompt
    assert out["acuerdos"][0]["busca"] == _SUG["busca"]
    assert "LOS ACUERDOS SUGERIDOS" in str(captured["system"])


def test_sin_descartados_no_hay_bloque(monkeypatch):
    captured: dict = {}
    monkeypatch.setattr(dl.settings, "ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setattr(dl.anthropic, "Anthropic", lambda **k: object())
    block = SimpleNamespace(type="tool_use", name="conclusion_consejo",
                            input={"conclusion": "c", "avance_roadmap": "", "riesgos": [], "acuerdos": []})
    monkeypatch.setattr(dl, "_create_with_retry",
                        lambda *a, **k: captured.update(k) or SimpleNamespace(content=[block], stop_reason="tool_use"))
    dl.run_deliberacion({"CFO": {"summary": "s"}}, {}, None, {}, None, 2026, 12)
    assert "DESCARTÓ" not in captured["messages"][0]["content"]


# ── El acta: sugeridos con su decisión, adoptados aparte ─────────────────────────────────────

def _texto(pdf: bytes) -> str:
    """Lo que el PDF pinta (sin compresión): sus literales, con los acentos (\\ooo) decodificados."""
    crudo = " ".join(x[1:-1].decode("latin-1") for x in re.findall(rb"\((?:[^()\\]|\\.)*\)", pdf))
    crudo = re.sub(r"\\([0-7]{3})", lambda m: bytes([int(m.group(1), 8)]).decode("cp1252"), crudo)
    return re.sub(r"\\(.)", r"\1", crudo)


def _acuerdo(texto, decision, status, **kw):
    return {"texto": texto, "texto_sugerido": texto, "decision": decision, "status": status,
            "prioridad": "alta", "pilar": "Rentabilidad", "responsable_sugerido": "Finanzas",
            "fecha_sugerida": "2026-12-15", "sugerencia": _SUG, **kw}


def test_acta_de_sesion_con_sugeridos_y_adoptados(monkeypatch):
    monkeypatch.setattr(rl_config, "pageCompression", 0)
    sesion = {
        "consejeros": ["CFO", "CSO", "CRO", "Auditor"],
        "acuerdos": [
            _acuerdo("Aprobar politica de credito", "aceptado", "abierto",
                     responsable_nombre="Laura", fecha_compromiso="2026-12-20"),
            _acuerdo("Contratar auditor", "descartado", "descartado"),
            _acuerdo("Revisar precios", "pendiente", "sugerido"),
        ],
        "revision_puntos": [{"punto": "Flujo de caja", "estado": "parcial", "lectura": "Sin conciliar.",
                             "decision": "Pedir la conciliación."}],
    }
    t = _texto(build_acta_pdf({"puntos": []}, "Acme", "Noviembre 2026", "2026-11-30", sesion=sesion))
    for esperado in ("Finanzas", "Estrategia", "Riesgos", "Auditoría", "Revisión del Consejo",
                     "4. Acuerdos sugeridos por el Consejo",
                     "Sugerencia 1", "Qué se identificó", "Por qué se sugiere", "Qué busca mejorar",
                     "Aceptado", "Descartado", "Pendiente de decisión", "5. Acuerdos adoptados",
                     "6. Resumen estratégico", "1 aceptados, 1 descartados y 1 pendientes de decisión",
                     "1 acuerdos abiertos", "15 dic 2026", "20 dic 2026"):
        assert esperado in t, esperado
    assert "Independiente" not in t  # sin pre-mortem en esta sesión
    adoptados = t.split("5. Acuerdos adoptados")[1].split("6. Resumen")[0]
    assert "Aprobar politica de credito" in adoptados
    assert "Contratar auditor" not in adoptados and "Revisar precios" not in adoptados
    # Lo que falta decidir se repite al final, como «pendiente de decisión», y nada más.
    pendientes = t.split("Sugerencias pendientes de decisión")[1].split("NOTA DE TRANSPARENCIA")[0]
    assert "Revisar precios" in pendientes
    assert "Aprobar politica de credito" not in pendientes and "Contratar auditor" not in pendientes


def test_acta_formato_del_consejo_consultivo(monkeypatch):
    """El formato que pidió el socio: título, «sujeto a validación», alcance, encabezado
    y pie de documento confidencial en cada página, y la nota de transparencia sobre la IA."""
    monkeypatch.setattr(rl_config, "pageCompression", 0)
    t = _texto(build_acta_pdf({"puntos": []}, "Acme", "Noviembre 2026", "2026-11-24", sesion={}))
    for esperado in ("Acta de la Sesión de Consejo Consultivo", "24 de noviembre de 2026",
                     "Documento sujeto a validación", "ALCANCE DEL ANÁLISIS",
                     "solo los acuerdos que el dueño acepta se vuelven acuerdos adoptados",
                     "Sesión de Consejo Consultivo · Acme", "Documento confidencial", "Página 1",
                     "NOTA DE TRANSPARENCIA SOBRE EL USO DE INTELIGENCIA ARTIFICIAL",
                     "No se subieron documentos para esta sesión."):
        assert esperado in t, esperado


def test_acta_lleva_la_conclusion_los_riesgos_y_los_documentos(monkeypatch):
    monkeypatch.setattr(rl_config, "pageCompression", 0)
    sesion = {
        "consejeros": ["CFO", "CSO", "CRO", "Auditor", "Retador"],
        "documentos": ["Estados financieros.pdf"],
        "conclusion": "La cartera crece mas rapido que las ventas.",
        "avance_roadmap": "El pilar de rentabilidad se atrasa.",
        "riesgos": [{"nivel": "rojo", "texto": "Caja para tres semanas.", "fuente": "Estados financieros.pdf, p. 2"},
                    {"nivel": "verde", "texto": "Bancos conciliados.", "fuente": ""}],
    }
    t = _texto(build_acta_pdf({"puntos": []}, "Acme", "Nov", "2026-11-30", sesion=sesion))
    for esperado in ("Independiente", "Estados financieros.pdf", "Conclusión del Consejo",
                     "La cartera crece mas rapido que las ventas.", "Avance contra el Roadmap",
                     "El pilar de rentabilidad se atrasa.", "Crítico", "Caja para tres semanas.",
                     "Estados financieros.pdf, p. 2", "Bajo control"):
        assert esperado in t, esperado


def test_acta_de_sesion_sin_aceptados(monkeypatch):
    monkeypatch.setattr(rl_config, "pageCompression", 0)
    sesion = {"consejeros": [], "acuerdos": [_acuerdo("Revisar precios", "pendiente", "sugerido")]}
    t = _texto(build_acta_pdf({"puntos": []}, "Acme", "Nov", "2026-11-30", sesion=sesion))
    assert "el dueño no ha aceptado ninguna sugerencia" in t


def test_acta_del_plan_sin_sesion(monkeypatch):
    monkeypatch.setattr(rl_config, "pageCompression", 0)
    cadena = {"puntos": [{"nombre": "Rentabilidad", "analisis": {}, "acuerdos": [
        {"descripcion": "Renegociar deuda", "responsable": "Ana", "fecha_compromiso": "2026-03-15",
         "status": "en_progreso"}]}]}
    t = _texto(build_acta_pdf(cadena, "Acme", "Dic 2026", "2026-12-08"))
    assert "aparecen en el acta de esa sesión" in t
    assert "Renegociar deuda" in t and "15 mar 2026" in t and "En progreso" in t
    assert "Sugerencia 1" not in t and "6. Resumen estratégico" in t
