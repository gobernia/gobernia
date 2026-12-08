"""Motor de la matriz FODA: síntesis de lo interno (hallazgos) + externo (factores) + metas.
Opus sin web_search, salida estructurada por tool use. Fallback determinista si no hay IA."""
import json

import anthropic

from app.core.config import settings
from app.services.ai.agents.base import _create_with_retry
from app.services.ai.modelos import pedir_herramienta
from app.services.ai.citas import sin_citas
from app.services.ai.planeacion import bloque_planeacion

FODA_TOOL = {
    "name": "matriz_foda",
    "description": "Devuelve la matriz FODA de la empresa.",
    "input_schema": {
        "type": "object",
        "properties": {
            "fortalezas": {"type": "array", "items": {"type": "string"}},
            "oportunidades": {"type": "array", "items": {"type": "string"}},
            "debilidades": {"type": "array", "items": {"type": "string"}},
            "amenazas": {"type": "array", "items": {"type": "string"}},
            "sintesis": {"type": "string"},
        },
        "required": ["fortalezas", "oportunidades", "debilidades", "amenazas", "sintesis"],
    },
}


def _pairs_from(value):
    """Devuelve (tipo, texto) tolerando todas las formas del modelo de Todd:
    dict {'nota'/'texto': str, 'clasificacion'/'tipo': str}, lista de dicts,
    lista de strings o string suelto."""
    def _one(v):
        if isinstance(v, dict):
            tipo = str(v.get("tipo") or v.get("clasificacion") or "").strip().lower()
            texto = str(v.get("texto") or v.get("nota") or v.get("detalle") or "").strip()
            return (tipo, texto)
        return ("", str(v or "").strip())

    if isinstance(value, dict):
        return [_one(value)]
    if isinstance(value, list):
        return [_one(v) for v in value]
    if value:
        return [_one(value)]
    return []


def _texts_by_tipo(d: dict, tipos: set) -> list[str]:
    out = []
    for items in (d or {}).values():
        for tipo, texto in _pairs_from(items):
            if tipo in tipos and texto:
                out.append(texto)
    return out


def _foda_fallback(hallazgos: dict, factores_externos: dict, metas_orden: list) -> dict:
    return {
        "fortalezas": _texts_by_tipo(hallazgos, {"fortaleza"}),
        "debilidades": _texts_by_tipo(hallazgos, {"debilidad", "parcial"}),
        "oportunidades": _texts_by_tipo(factores_externos, {"oportunidad"}),
        "amenazas": _texts_by_tipo(factores_externos, {"amenaza"}),
        "sintesis": "",
        "metas_priorizadas": [str(m) for m in (metas_orden or [])],
    }


_SYSTEM = (
    "Eres un analista estratégico senior del consejo de Gobernia. Construye la matriz FODA de la empresa "
    "en español, integrando lo INTERNO (fortalezas/debilidades) con lo EXTERNO (oportunidades/amenazas del "
    "entorno) y el diagnóstico.\n"
    "ES UN ANÁLISIS, NO UN PLAN: NO incluyas prioridades, recomendaciones, ni pasos a seguir; tampoco digas "
    "qué atender primero. Solo el análisis de la situación.\n"
    "ESTILO EJECUTIVO: lenguaje claro y directo, SIN jerga técnica. Cada punto debe expresar su IMPLICACIÓN "
    "ESTRATÉGICA (qué significa para el negocio), no una mera descripción. 3-6 puntos por cuadrante, frases "
    "cortas y potentes.\n"
    "En 'sintesis' (2-3 oraciones) da la LECTURA ESTRATÉGICA del cruce: cómo se relacionan las fortalezas "
    "con las oportunidades y las debilidades con las amenazas, y qué posición estratégica revela ese cruce. "
    "SIN recomendar acciones ni prioridades. No inventes datos que no estén en la información dada."
)


def generate_foda(memory_buffer: dict, diagnostico_content: dict,
                  factores_externos: dict, metas_orden: list,
                  perspectivas: dict | None = None) -> dict:
    hallazgos = ((diagnostico_content or {}).get("fortalezas_debilidades")
                 or (memory_buffer or {}).get("hallazgos") or {})
    fallback = _foda_fallback(hallazgos, factores_externos, metas_orden)
    if not settings.ANTHROPIC_API_KEY:
        return fallback

    secciones = []
    for s in ((diagnostico_content or {}).get("sections") or [])[:4]:
        if s.get("body"):
            secciones.append(f"{s.get('title','')}: {sin_citas(s['body'])[:600]}")
    user = (
        "HALLAZGOS INTERNOS:\n" + json.dumps(hallazgos, ensure_ascii=False)[:2500] + "\n\n"
        "FACTORES EXTERNOS:\n" + json.dumps(factores_externos or {}, ensure_ascii=False)[:2500] + "\n\n"
        "DIAGNÓSTICO (web):\n" + ("\n".join(secciones) or "(n/d)")[:2500] + "\n\n"
        "METAS PRIORITARIAS (en orden):\n" + json.dumps([str(m) for m in (metas_orden or [])], ensure_ascii=False)
    )
    user += bloque_planeacion(
        memory_buffer,
        "\nPLANEACIÓN ESTRATÉGICA QUE LA EMPRESA YA TIENE (resumen del documento del dueño; tómala en "
        "cuenta: sus objetivos y prioridades son parte de su realidad interna):", max_chars=2500)
    persp = perspectivas or {}
    if any(persp.get(k) for k in ("contradicciones", "puntos_ciegos", "coincidencias")):
        user += ("\n\nPERSPECTIVAS DE OTRAS VOCES:\n" + json.dumps(
            {k: persp.get(k) for k in ("coincidencias", "contradicciones", "puntos_ciegos")},
            ensure_ascii=False)[:1500])
    try:
        client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY, timeout=300.0)
        response = pedir_herramienta(
            _create_with_retry, client, model=settings.DIAGNOSTICO_AI_MODEL, max_tokens=2048,
            system=_SYSTEM, messages=[{"role": "user", "content": user}],
            tool=FODA_TOOL, effort=settings.DIAGNOSTICO_AI_EFFORT,
        )
        block = next((b for b in response.content if getattr(b, "type", None) == "tool_use"), None)
        d = dict(block.input) if block is not None and isinstance(block.input, dict) else {}
        if not d:
            return fallback
        return {
            "fortalezas": [str(x) for x in (d.get("fortalezas") or [])],
            "oportunidades": [str(x) for x in (d.get("oportunidades") or [])],
            "debilidades": [str(x) for x in (d.get("debilidades") or [])],
            "amenazas": [str(x) for x in (d.get("amenazas") or [])],
            "sintesis": str(d.get("sintesis") or ""),
            "metas_priorizadas": [str(m) for m in (metas_orden or [])],
        }
    except Exception:
        return fallback
