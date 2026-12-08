"""Acuerdos SUGERIDOS del Consejo (pedido del socio de Gobernia, dic 2026).

En cada sesión mensual el Consejo propone acuerdos, cada uno con su explicación: qué se identificó,
por qué se sugiere y qué busca mejorar. El dueño decide: los que ACEPTA se vuelven acuerdos
adoptados (un `Compromiso` normal, «abierto»); los que DESCARTA quedan registrados para que el
Consejo no los vuelva a sugerir igual.

Se guarda en el mismo `Compromiso`, sin migración:
  · status «sugerido»   → pendiente de decisión
  · status «descartado» → el dueño lo descartó
  · cualquier otro      → adoptado («abierto», «en_progreso», «completado», «cerrado»). Los acuerdos
    de las sesiones anteriores a esta función ya eran adoptados y se quedan así.
  · source["sugerencia"] = {situacion, por_que, busca, texto, responsable, fecha} (lo que propuso el
    Consejo, tal cual) y source["decision"] = {estado, fecha, editado}.
"""
from datetime import date, datetime, timezone

SUGERIDO = "sugerido"
DESCARTADO = "descartado"
NO_ADOPTADOS = (SUGERIDO, DESCARTADO)
CERRADOS = ("completado", "cerrado")

PENDIENTE, ACEPTADO = "pendiente", "aceptado"


def decision(c) -> str:
    """«pendiente», «descartado» o «aceptado» (todo acuerdo que no es sugerencia ya fue adoptado)."""
    if c.status == SUGERIDO:
        return PENDIENTE
    if c.status == DESCARTADO:
        return DESCARTADO
    return ACEPTADO


def sugerencia(c) -> dict:
    """La explicación del Consejo. Los acuerdos de antes solo traen su `racional` (el «por qué»)."""
    s = (c.source or {}).get("sugerencia") or {}
    return {
        "situacion": str(s.get("situacion") or ""),
        "por_que": str(s.get("por_que") or c.racional or ""),
        "busca": str(s.get("busca") or ""),
    }


def acuerdo_dict(c) -> dict:
    """Un acuerdo de la sesión, como lo leen la pantalla y el acta."""
    s = (c.source or {}).get("sugerencia") or {}
    return {
        "id": str(c.id),
        "texto": c.descripcion,
        "responsable_sugerido": str(s.get("responsable") or c.responsable_nombre or ""),
        "responsable_nombre": c.responsable_nombre,
        "responsable_email": c.responsable_email,
        "fecha_compromiso": c.fecha_compromiso.isoformat() if c.fecha_compromiso else None,
        "fecha_sugerida": str(s.get("fecha") or "") or None,
        "texto_sugerido": str(s.get("texto") or c.descripcion),
        "prioridad": c.prioridad,
        "pilar": c.pilar or "",
        "racional": c.racional or "",
        "status": c.status,
        "decision": decision(c),
        "sugerencia": sugerencia(c),
    }


def source_de_sugerencia(board_session_id, a: dict) -> dict:
    """El `source` de un acuerdo recién sugerido por la deliberación."""
    return {
        "board_session_id": str(board_session_id),
        "sugerencia": {
            "situacion": a.get("situacion") or "",
            "por_que": a.get("por_que") or a.get("racional") or "",
            "busca": a.get("busca") or "",
            "texto": a.get("texto") or "",
            "responsable": a.get("responsable_sugerido") or "",
            "fecha": a.get("fecha_sugerida") or "",
        },
    }


def con_decision(source: dict | None, estado: str, editado: bool = False) -> dict:
    """`source` con la decisión del dueño anotada (copia nueva, para que el JSONB se guarde)."""
    nuevo = dict(source or {})
    nuevo["decision"] = {
        "estado": estado,
        "fecha": datetime.now(timezone.utc).isoformat(),
        "editado": editado,
    }
    return nuevo


def fecha_o_none(v) -> date | None:
    try:
        return date.fromisoformat(str(v).strip())
    except (TypeError, ValueError):
        return None
