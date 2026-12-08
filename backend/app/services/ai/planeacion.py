"""La planeación estratégica que la empresa YA tiene (pedido del socio de Gobernia, dic 2026).

En la entrevista, si el dueño dice que tiene una planeación estratégica escrita, la sube. La IA la
lee una sola vez y guarda un resumen estructurado (misión, visión, objetivos con metas e
indicadores, prioridades, iniciativas y lo que el documento no define) en
memory_buffer["planeacion_estrategica"]. De ahí la toman:
  · Todd, para no preguntar lo que el documento ya dice y profundizar en lo que no;
  · el diagnóstico, para contrastar lo planeado con la realidad;
  · el FODA y el Roadmap, para partir de los objetivos que ya existen;
  · los consejeros, para recomendar considerando el plan de la empresa.

Fuera del expediente que Todd reescribe en cada turno: así no se pierde ni hace más lentos sus turnos.
Sin acceso a la base de datos (lo usan los módulos de IA).
"""
import base64
import logging

import anthropic

from app.core.config import settings
from app.services.ai.doc_blocks import build_doc_blocks, classify_document
from app.services.ai.modelos import ajustes_ai, pedir_herramienta

_log = logging.getLogger(__name__)

CLAVE = "planeacion_estrategica"
TIPO_DOCUMENTO = "planeacion_estrategica"

_MAX_OBJETIVOS, _MAX_ITEMS = 12, 10

_SYSTEM = (
    "Lees el documento que el dueño de una empresa subió a Gobernia como su PLANEACIÓN ESTRATÉGICA. "
    "Extrae SOLO lo que el documento dice, con sus cifras y fechas tal cual: no inventes, no completes "
    "y no opines. Si algo no aparece, déjalo vacío. Si el documento no es una planeación estratégica "
    "(ni un plan de negocios o documento con la misión, visión u objetivos de la empresa), dilo."
)

PLANEACION_TOOL = {
    "name": "resumen_planeacion",
    "description": "Entrega lo que dice la planeación estratégica que subió el dueño.",
    "input_schema": {
        "type": "object",
        "properties": {
            "es_planeacion": {
                "type": "boolean",
                "description": (
                    "true si es una planeación estratégica, plan de negocios o documento con la misión, "
                    "visión u objetivos de la empresa; false si es otra cosa (un CV, una factura, un "
                    "estado de cuenta…)."
                ),
            },
            "que_es": {
                "type": "string",
                "description": "Qué documento es, en pocas palabras ('Planeación estratégica 2025-2027', 'Un currículum').",
            },
            "resumen": {"type": "string", "description": "Qué plantea la planeación, en 2-3 oraciones."},
            "horizonte": {"type": "string", "description": "Periodo que cubre ('2025-2027'); vacío si no lo dice."},
            "mision": {"type": "string"},
            "vision": {"type": "string"},
            "objetivos": {
                "type": "array",
                "description": "Los objetivos estratégicos, con sus metas e indicadores tal como vienen.",
                "items": {
                    "type": "object",
                    "properties": {
                        "objetivo": {"type": "string"},
                        "metas": {"type": "array", "items": {"type": "string"}},
                        "indicadores": {"type": "array", "items": {"type": "string"}},
                        "plazo": {"type": "string"},
                    },
                    "required": ["objetivo"],
                },
            },
            "prioridades": {
                "type": "array", "items": {"type": "string"},
                "description": "Prioridades, ejes o líneas estratégicas.",
            },
            "iniciativas": {
                "type": "array", "items": {"type": "string"},
                "description": "Proyectos o iniciativas concretas que menciona.",
            },
            "vacios": {
                "type": "array", "items": {"type": "string"},
                "description": (
                    "Lo que la planeación NO define y convendría preguntar: metas sin número, objetivos "
                    "sin indicador, sin responsable o sin fecha."
                ),
            },
        },
        "required": ["es_planeacion", "que_es", "resumen", "objetivos", "vacios"],
    },
}


def _txt(v) -> str:
    return str(v or "").strip()


def _lista(v, tope: int = _MAX_ITEMS) -> list[str]:
    if isinstance(v, str):
        v = [v]
    return [t for t in (_txt(x) for x in (v if isinstance(v, list) else [])) if t][:tope]


def parse_planeacion(d: dict | None) -> dict:
    """El resumen normalizado: textos limpios, listas acotadas, objetivos sin texto fuera."""
    d = d if isinstance(d, dict) else {}
    objetivos = []
    for o in (d.get("objetivos") if isinstance(d.get("objetivos"), list) else []):
        if isinstance(o, str):
            o = {"objetivo": o}
        if not isinstance(o, dict) or not _txt(o.get("objetivo")):
            continue
        objetivos.append({
            "objetivo": _txt(o.get("objetivo")),
            "metas": _lista(o.get("metas"), 6),
            "indicadores": _lista(o.get("indicadores"), 6),
            "plazo": _txt(o.get("plazo")),
        })
    es = d.get("es_planeacion")
    return {
        "es_planeacion": es is not False and _txt(es).lower() != "false",
        "que_es": _txt(d.get("que_es")),
        "resumen": _txt(d.get("resumen")),
        "horizonte": _txt(d.get("horizonte")),
        "mision": _txt(d.get("mision")),
        "vision": _txt(d.get("vision")),
        "objetivos": objetivos[:_MAX_OBJETIVOS],
        "prioridades": _lista(d.get("prioridades")),
        "iniciativas": _lista(d.get("iniciativas")),
        "vacios": _lista(d.get("vacios"), 8),
    }


def se_puede_leer(filename: str) -> bool:
    return classify_document(filename) is not None


def extraer_planeacion(contenido: bytes, filename: str) -> dict:
    """Lee el documento con la IA (una llamada) y devuelve `parse_planeacion`. Lanza si falla.
    Sin API key (desarrollo), un resumen vacío: el documento se guarda igual."""
    if not settings.ANTHROPIC_API_KEY:
        return parse_planeacion({"es_planeacion": True})
    kind, media_type = classify_document(filename) or (None, None)
    if kind is None:
        raise ValueError(f"formato que la IA no lee: {filename}")
    bloques = build_doc_blocks([{
        "kind": kind, "media_type": media_type, "label": f"Documento: «{filename}»",
        "data": base64.b64encode(contenido).decode("ascii"),
    }])
    from app.services.ai.agents.base import _create_with_retry  # aquí: agents.base usa este módulo

    client = anthropic.Anthropic(api_key=settings.ANTHROPIC_API_KEY, timeout=180.0)
    response = pedir_herramienta(
        _create_with_retry, client, model=settings.AI_MODEL, max_tokens=4096, system=_SYSTEM,
        messages=[{"role": "user", "content": [
            *bloques, {"type": "text", "text": "Lee el documento y entrega su resumen con la herramienta."},
        ]}],
        tool=PLANEACION_TOOL, **ajustes_ai(),
    )
    bloque = next((b for b in response.content if getattr(b, "type", None) == "tool_use"), None)
    if bloque is None or not isinstance(bloque.input, dict):
        raise RuntimeError("la IA no entregó el resumen de la planeación")
    return parse_planeacion(bloque.input)


def texto_planeacion(plan: dict | None, max_chars: int = 3500) -> str:
    """El resumen como texto para un prompt ("" si no hay planeación)."""
    if not isinstance(plan, dict) or not plan:
        return ""
    lineas = []
    cabeza = " · ".join(x for x in (
        f"Documento: «{plan['archivo']}»" if _txt(plan.get("archivo")) else "",
        f"Horizonte: {plan['horizonte']}" if _txt(plan.get("horizonte")) else "",
    ) if x)
    if cabeza:
        lineas.append(cabeza)
    for etiqueta, clave in (("Resumen", "resumen"), ("Misión", "mision"), ("Visión", "vision")):
        if _txt(plan.get(clave)):
            lineas.append(f"{etiqueta}: {_txt(plan[clave])}")
    objetivos = [o for o in (plan.get("objetivos") or []) if isinstance(o, dict) and _txt(o.get("objetivo"))]
    if objetivos:
        lineas.append("Objetivos:")
        for i, o in enumerate(objetivos, start=1):
            linea = f"  {i}. {_txt(o['objetivo'])}"
            if _txt(o.get("plazo")):
                linea += f" (plazo: {_txt(o['plazo'])})"
            if o.get("metas"):
                linea += " — metas: " + "; ".join(_lista(o["metas"], 6))
            if o.get("indicadores"):
                linea += " — indicadores: " + "; ".join(_lista(o["indicadores"], 6))
            lineas.append(linea)
    for etiqueta, clave in (("Prioridades", "prioridades"), ("Iniciativas", "iniciativas"),
                            ("Lo que el documento no define", "vacios")):
        if plan.get(clave):
            lineas.append(f"{etiqueta}: " + "; ".join(_lista(plan[clave])))
    texto = "\n".join(lineas)
    return texto if len(texto) <= max_chars else texto[: max_chars - 1].rstrip() + "…"


def planeacion_de(memory_buffer: dict | None) -> dict | None:
    plan = (memory_buffer or {}).get(CLAVE)
    return plan if isinstance(plan, dict) and plan else None


def bloque_planeacion(memory_buffer: dict | None, encabezado: str, max_chars: int = 3500) -> str:
    """"\\n{encabezado}\\n{resumen}\\n" para sumar a un prompt, o "" si la empresa no subió planeación."""
    texto = texto_planeacion(planeacion_de(memory_buffer), max_chars)
    return f"\n{encabezado}\n{texto}\n" if texto else ""
