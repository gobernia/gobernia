"""La planeación estratégica que la empresa YA tiene (pedido del socio de Gobernia, dic 2026): el dueño
la sube en la entrevista, la IA la resume una vez y de ahí la toman Todd, el diagnóstico, el FODA,
el Roadmap y los consejeros. Fuera del expediente que Todd reescribe en cada turno."""
from types import SimpleNamespace

import pytest

from app.services.ai import planeacion as pl

_PLAN = {
    "archivo": "Plan 2026-2028.pdf", "horizonte": "2026-2028",
    "resumen": "Crecer en el Bajío con margen sano.", "mision": "Alimentar al campo.",
    "vision": "Ser el distribuidor líder del Bajío.",
    "objetivos": [{"objetivo": "Crecer ventas 30%", "metas": ["$120 M en 2028"],
                   "indicadores": ["Ventas anuales"], "plazo": "2028"}],
    "prioridades": ["Rentabilidad"], "iniciativas": ["Abrir sucursal León"],
    "vacios": ["Metas sin responsable"],
}
_MB = {"company": {"name": "Agro"}, pl.CLAVE: _PLAN}


# ── El resumen ───────────────────────────────────────────────────────────────────────────────

def test_parse_normaliza_y_acota():
    d = pl.parse_planeacion({
        "es_planeacion": True, "que_es": " Planeación 2026 ", "objetivos": [
            "Crecer", {"objetivo": "  "}, {"objetivo": "Margen 18%", "metas": "Llegar a 18%", "plazo": 2027}],
        "prioridades": ["a", "", None, "b"], "vacios": [str(i) for i in range(20)],
    })
    assert d["que_es"] == "Planeación 2026"
    assert [o["objetivo"] for o in d["objetivos"]] == ["Crecer", "Margen 18%"]
    assert d["objetivos"][1]["metas"] == ["Llegar a 18%"] and d["objetivos"][1]["plazo"] == "2027"
    assert d["prioridades"] == ["a", "b"] and len(d["vacios"]) == 8


@pytest.mark.parametrize("valor,esperado", [(False, False), ("false", False), (True, True), (None, True)])
def test_es_planeacion(valor, esperado):
    assert pl.parse_planeacion({"es_planeacion": valor})["es_planeacion"] is esperado


def test_texto_para_los_prompts():
    t = pl.texto_planeacion(_PLAN)
    for esperado in ("«Plan 2026-2028.pdf»", "Horizonte: 2026-2028", "Visión: Ser el distribuidor",
                     "1. Crecer ventas 30% (plazo: 2028) — metas: $120 M en 2028 — indicadores: Ventas anuales",
                     "Iniciativas: Abrir sucursal León", "Lo que el documento no define: Metas sin responsable"):
        assert esperado in t, esperado
    assert len(pl.texto_planeacion({**_PLAN, "resumen": "x" * 5000}, max_chars=300)) == 300
    assert pl.texto_planeacion(None) == "" and pl.bloque_planeacion({}, "TÍTULO") == ""
    assert pl.bloque_planeacion(_MB, "TÍTULO").startswith("\nTÍTULO\n")


def test_extraer_lee_el_documento_con_la_ia(monkeypatch):
    llamadas = []
    monkeypatch.setattr(pl.settings, "ANTHROPIC_API_KEY", "sk-test")
    monkeypatch.setattr(pl.anthropic, "Anthropic", lambda **k: object())
    uso = SimpleNamespace(type="tool_use", name="resumen_planeacion",
                          input={"es_planeacion": True, "que_es": "Plan", "resumen": "r", "objetivos": [], "vacios": []})
    monkeypatch.setattr(pl, "pedir_herramienta", lambda *a, **k: llamadas.append(k) or SimpleNamespace(content=[uso]))
    d = pl.extraer_planeacion(b"%PDF-1.4 algo", "plan.pdf")
    assert d["resumen"] == "r" and d["es_planeacion"] is True
    contenido = llamadas[0]["messages"][0]["content"]
    assert any(b.get("type") == "document" for b in contenido)  # el PDF va completo, como documento
    assert llamadas[0]["tool"] is pl.PLANEACION_TOOL


def test_sin_api_key_guarda_sin_resumen(monkeypatch):
    monkeypatch.setattr(pl.settings, "ANTHROPIC_API_KEY", "")
    assert pl.extraer_planeacion(b"x", "plan.pdf")["es_planeacion"] is True


def test_formatos_que_se_leen():
    assert pl.se_puede_leer("plan.pdf") and pl.se_puede_leer("plan.docx") and pl.se_puede_leer("plan.xlsx")
    assert not pl.se_puede_leer("plan.xls")


# ── Quién la usa ─────────────────────────────────────────────────────────────────────────────

def test_todd_la_recibe_al_final_de_sus_instrucciones():
    from app.services.ai.todd import agent
    bloques = agent.build_system_blocks({"company": {}}, agent.planeacion_txt(_PLAN))
    texto = "".join(b["text"] for b in bloques)
    assert "PLANEACIÓN ESTRATÉGICA QUE SUBIÓ EL DUEÑO" in texto and "Crecer ventas 30%" in texto
    assert "regla 7" in texto and "7. PLANEACIÓN ESTRATÉGICA" in texto
    assert agent.planeacion_txt(None) == ""
    # La parte fija (en caché) no cambia: la planeación va en la parte variable, con el expediente.
    assert "Crecer ventas 30%" not in bloques[0]["text"]


def test_todd_ofrece_el_boton():
    from app.services.ai.todd import agent
    assert "ofrecer_subir_planeacion" not in agent.RESPONSE_TOOL["input_schema"]["required"]
    t = agent._normalize_turn({"message": "¿La subes?", "input": "text", "state": {}, "ofrecer_subir_planeacion": True})
    assert t["subir_planeacion"] is True
    assert agent._normalize_turn({"message": "x", "input": "text", "state": {}})["subir_planeacion"] is False


def test_todd_turn_pasa_la_planeacion(monkeypatch):
    from app.services.ai.todd import agent
    vistos = {}
    monkeypatch.setattr(agent.settings, "ANTHROPIC_API_KEY", "sk-test")
    monkeypatch.setattr(agent.anthropic, "Anthropic", lambda **k: None)
    uso = SimpleNamespace(type="tool_use", input={"message": "¿Qué tanto se cumple?", "input": "text", "state": {}})

    def fake_turno(client, al_avanzar=None, *, system, messages):
        vistos["system"] = "".join(b["text"] for b in system)
        return SimpleNamespace(content=[uso], stop_reason="tool_use")
    monkeypatch.setattr(agent, "pedir_turno", fake_turno)
    agent.run_todd_turn([{"role": "user", "text": "Ya subí mi planeación"}], {}, planeacion=_PLAN)
    assert "Abrir sucursal León" in vistos["system"]


def test_diagnostico_foda_roadmap_y_consejeros_la_toman():
    from app.services.ai import diagnostico_estrategico as de, roadmap as rm
    from app.services.ai.agents.base import _build_company_context
    assert "PLANEACIÓN ESTRATÉGICA QUE LA EMPRESA YA TIENE" in de.build_prompt(_MB)
    assert "Crecer ventas 30%" in de.build_prompt(_MB)
    assert "PLANEACIÓN" not in de.build_prompt({"company": {"name": "Agro"}})
    _, user = rm._contexto(_MB, {}, None)
    assert "El roadmap PARTE de ella" in user and "$120 M en 2028" in user
    assert "Crecer ventas 30%" in _build_company_context(_MB)
    assert "PLANEACIÓN" not in _build_company_context({"company": {"name": "Agro"}})


def test_foda_la_toma(monkeypatch):
    from app.services.ai import foda
    vistos = {}
    monkeypatch.setattr(foda.settings, "ANTHROPIC_API_KEY", "sk-test")
    monkeypatch.setattr(foda.anthropic, "Anthropic", lambda **k: None)
    uso = SimpleNamespace(type="tool_use", input={"fortalezas": ["a"], "sintesis": "s"})
    monkeypatch.setattr(foda, "pedir_herramienta",
                        lambda *a, **k: vistos.update(k) or SimpleNamespace(content=[uso]))
    foda.generate_foda(_MB, {}, {}, [])
    assert "Abrir sucursal León" in vistos["messages"][0]["content"]
