"""
Etapa 9 — BoardSession: sesiones de consejo recurrentes con agentes IA.

POST   /board-sessions                        → crear sesión del periodo
GET    /board-sessions                        → listar sesiones del usuario
GET    /board-sessions/{id}                   → detalle + mensajes
POST   /board-sessions/{id}/kpis             → ingresar KPIs del periodo
POST   /board-sessions/{id}/analyse          → trigger análisis de los 4 agentes
POST   /board-sessions/{id}/chat             → enviar mensaje a un agente
GET    /board-sessions/{id}/chat             → historial del chat
"""
import asyncio
import base64
import logging
import secrets
import uuid
from datetime import date, datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response, status
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import delete, func, select
from sqlalchemy.orm import selectinload
from sqlalchemy.orm.attributes import flag_modified

from app.api.v1.company.service import get_logo_bytes
from app.services.pdf.acta_pdf import build_acta_pdf
from app.services.data_completeness import missing_company_profile
from app.core.dependencies import get_current_user_id, get_db
from app.models.action_plan import ActionTask
from app.models.annual_plan import AnnualPlan, MonthlyPlan
from app.models.board_session import BoardSession
from app.models.chat_message import ChatMessage
from app.models.compromiso import Compromiso
from app.models.document import Document
from app.models.evidence import Evidence
from app.models.onboarding_session import OnboardingSession
from app.services.ai.agents.deliberacion import run_deliberacion
from app.services.ai.agents.validacion import validar_evidencias
from app.services.ai.annual_plan_generator import compute_active_month_index
from app.schemas.board_session import (
    AnalysisRequest,
    BoardSessionCreate,
    BoardSessionDetail,
    BoardSessionKPIsInput,
    BoardSessionSummary,
    ChatMessageInput,
    ChatMessageOut,
    normalize_agent_analyses,
)
from app.schemas.etapa7 import DOCUMENT_TYPE_LABELS
from app.services.ai.agents.base import (
    AGENT_DOC_TYPES,
    failed_agent_analysis,
    run_agent_analysis,
    run_agent_chat,
    run_agent_chat_stream,
    run_challenger_critique,
    run_agent_revision,
)
from app.services.ai.doc_blocks import build_doc_blocks, classify_docs, select_for_agent
from app.services.documents.storage import download_from_storage
from app.services.evidencia_revision import validacion_visible
from app.services.governance.acuerdos import (
    CERRADOS, DESCARTADO, NO_ADOPTADOS, SUGERIDO, acuerdo_dict, fecha_o_none, source_de_sugerencia,
)
from app.services.periodicidad import etiqueta_periodo, meses_por_periodo, periodo_de_mes
from app.api.v1.board_sessions.documents import router as documents_router

_log = logging.getLogger(__name__)

# Documentos del repositorio de la empresa que se consideran por sesión (los más recientes).
_MAX_DOCS_REPOSITORIO = 12

router = APIRouter(prefix="/board-sessions", tags=["board-sessions"])
router.include_router(documents_router)

# Nota que recibe el agente cuando su análisis con documentos falló y se reintenta sin ellos.
_NOTA_SIN_DOCUMENTOS = (
    "No pude abrir los documentos de esta sesión (pueden estar dañados, protegidos con "
    "contraseña o ser demasiado extensos). Analiza solo con el contexto y los KPIs, deja "
    "todas las `fuente` vacías y pídele al dueño que los vuelva a subir en PDF válido."
)

_MONTH_NAMES = [
    "", "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
    "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
]


def _periodo_label(year: int, month: int) -> str:
    """Etiqueta humana del periodo. month=0 → sesión de TODO el plan."""
    return f"Todo el plan · {year}" if month == 0 else f"{_MONTH_NAMES[month]} {year}"


VALID_AGENTS = {"CFO", "CSO", "CRO", "Auditor"}

# Cómo se lee cada estatus Kanban en el bloque de AVANCE que ve el Consejo.
_STATUS_LABEL = {
    "completada": "completada",
    "en_progreso": "en proceso",
    "pendiente": "sin ejecutar",
}


_VEREDICTO_LABEL = {
    "validada": "validada (la evidencia lo sustenta)",
    "parcial": "avance parcial (la evidencia cubre solo una parte)",
    "insuficiente": "falta sustento",
    "revisando": "revisándose",
    "sin_revisar": "sin revisar",
}


def _format_avance_tareas(months, tasks_by_obj: dict, active_index: int,
                          evidencias: dict | None = None,
                          periodicidad: str | None = None) -> str | None:
    """
    Bloque de texto 'AVANCE DEL PLAN' para los consejeros y la deliberación: totales de
    cumplimiento (hechas / en proceso / sin ejecutar) + el detalle de las tareas del periodo
    actual y las incompletas arrastradas de meses anteriores. Con `evidencias` ({task_id: nº de
    documentos}), cada tarea dice si tiene evidencia y qué dictaminó el Auditor al leerla.
    Devuelve None si el plan no tiene tareas.
    """
    all_tasks = [t for m in months for o in m.objectives for t in tasks_by_obj.get(o.id, [])]
    if not all_tasks:
        return None

    hechas = sum(1 for t in all_tasks if t.status == "completada")
    en_proceso = sum(1 for t in all_tasks if t.status == "en_progreso")
    sin_ejecutar = len(all_tasks) - hechas - en_proceso

    def _evidencia(t) -> str:
        if evidencias is None:
            return ""
        n = evidencias.get(t.id, 0)
        if not n:
            return " · sin evidencia"
        v = validacion_visible(getattr(t, "validacion", None)) or {}
        veredicto = _VEREDICTO_LABEL.get(v.get("estado") or "sin_revisar", "sin revisar")
        motivo = f" — {v['motivo']}" if v.get("motivo") else ""
        return f" · evidencia: {n} documento(s); Auditor: {veredicto}{motivo}"

    def _line(t, sufijo: str = "") -> str:
        estado = _STATUS_LABEL.get(t.status, t.status)
        resp = f" (resp. {t.owner})" if t.owner else ""
        return f"  - [{estado}] {t.title}{resp}{sufijo}{_evidencia(t)}"

    lines = [
        f"Totales del plan: {hechas} completada(s), {en_proceso} en proceso, "
        f"{sin_ejecutar} sin ejecutar (de {len(all_tasks)} tareas)."
    ]

    # El "periodo actual" es el bloque (mes, trimestre o semestre) que contiene el mes activo.
    periodo_activo = periodo_de_mes(active_index, periodicidad)
    del_periodo = [m for m in months if periodo_de_mes(m.month_index, periodicidad) == periodo_activo]
    if del_periodo:
        actual_tasks = [t for m in del_periodo for o in m.objectives for t in tasks_by_obj.get(o.id, [])]
        if meses_por_periodo(periodicidad) == 1:
            label = f"{_MONTH_NAMES[del_periodo[0].period_month]} {del_periodo[0].period_year}"
        else:
            label = etiqueta_periodo([(m.period_year, m.period_month) for m in del_periodo],
                                     periodicidad, periodo_activo)
        lines.append(f"\nTareas del periodo que se sesiona ({label}) — revísalas UNA POR UNA:")
        lines.extend(_line(t) for t in actual_tasks) if actual_tasks else \
            lines.append("  (sin tareas asignadas a este mes)" if meses_por_periodo(periodicidad) == 1
                         else "  (sin tareas asignadas a este periodo)")

    arrastradas = [
        (m, t)
        for m in months if periodo_de_mes(m.month_index, periodicidad) < periodo_activo
        for o in m.objectives for t in tasks_by_obj.get(o.id, [])
        if t.status != "completada"
    ]
    if arrastradas:
        previos = "meses" if meses_por_periodo(periodicidad) == 1 else "periodos"
        lines.append(f"\nTareas arrastradas de {previos} anteriores (incompletas):")
        for m, t in arrastradas:
            origen = f"{_MONTH_NAMES[m.period_month]} {m.period_year}"
            lines.append(_line(t, sufijo=f" — viene de {origen}"))

    return "\n".join(lines)


def _format_acuerdos_previos(rows, today: date) -> str | None:
    """Bloque 'ACUERDOS PENDIENTES DE SESIONES ANTERIORES': descripción, responsable, fecha y si
    está vencido. Devuelve None si no hay acuerdos abiertos que arrastrar."""
    if not rows:
        return None
    lines = []
    for c in rows:
        resp = c.responsable_nombre or "(sin responsable asignado)"
        if c.fecha_compromiso:
            fecha = c.fecha_compromiso.isoformat()
            vencido = " — VENCIDO" if c.fecha_compromiso < today else ""
        else:
            fecha, vencido = "(sin fecha)", ""
        lines.append(
            f"  - {c.descripcion} · resp. {resp} · fecha {fecha} · estatus «{c.status}»{vencido}"
        )
    return "\n".join(lines)


# Orden en que el acta nombra a los consejeros que participaron.
_ORDEN_CONSEJEROS = ("CFO", "CSO", "CRO", "Auditor")

# Cuántos acuerdos descartados (los más recientes) se le recuerdan al Consejo.
_MAX_DESCARTADOS = 15

# Lo que se guarda del veredicto del Auditor en task.validacion (además de fechas y origen).
_CAMPOS_VEREDICTO = ("estado", "motivo", "documento", "otro_documento", "cubre", "falta", "alternativas")


async def _validar_evidencias_del_periodo(candidates: list[dict], memory_buffer: dict) -> dict:
    """
    Corre la validación de la evidencia de las tareas del periodo (fuera de la conexión de DB).

    `candidates`: [{task_id, title, status, evidences:[{s3_key, filename, size_bytes}]}] — cargadas
    ANTES de cerrar la conexión. Devuelve {task_id: {"estado", "motivo"}} solo para las tareas que
    se resolvieron (una tarea sin evidencia y no `completada` no se toca).

    - Determinista (sin IA): `completada` con CERO evidencias → insuficiente. No gasta tokens.
    - Con evidencia: descarga los documentos legibles y llama al Auditor (`validar_evidencias`).
    """
    import anyio

    resultados: dict = {}
    ai_batch: list[dict] = []

    for c in candidates:
        evs = c.get("evidences") or []
        if not evs:
            if c["status"] == "completada":
                resultados[c["task_id"]] = {
                    "estado": "insuficiente",
                    "motivo": "Marcada como hecha pero sin ningún documento que lo respalde.",
                }
            # en_progreso / pendiente sin evidencia: no reclama cumplimiento → no se valida.
            continue

        # Tiene evidencia: seleccionar y descargar los documentos legibles (PDF/imagen).
        readable, unreadable = classify_docs(evs)
        selected, _note = select_for_agent(readable, unreadable)
        docs: list[dict] = []
        for d in selected:
            raw = await anyio.to_thread.run_sync(lambda k=d["s3_key"]: download_from_storage(k))
            if raw is None:
                continue
            docs.append({
                "kind": d["kind"],
                "media_type": d["media_type"],
                "data": base64.b64encode(raw).decode("ascii"),
                "label": f"Documento «{d['filename']}»",
            })
        ai_batch.append({
            "task_id": c["task_id"],
            "title": c["title"],
            "status": c["status"],
            "required_doc": c.get("required_doc"),
            "description": c.get("description"),
            "docs": build_doc_blocks(docs),
        })

    if ai_batch:
        veredictos = await anyio.to_thread.run_sync(
            lambda: validar_evidencias(ai_batch, memory_buffer)
        )
        for v in veredictos:
            resultados[str(v["task_id"])] = {k: v[k] for k in _CAMPOS_VEREDICTO if k in v}

    return resultados


async def _get_onboarding_or_404(
    user_id: str, db: AsyncSession
) -> OnboardingSession:
    result = await db.execute(
        select(OnboardingSession)
        .where(OnboardingSession.user_id == user_id)
        .order_by(OnboardingSession.created_at.desc())
    )
    session = result.scalars().first()
    if not session:
        raise HTTPException(status_code=404, detail="Perfil de empresa no encontrado. Completa el onboarding primero.")
    if 8 not in (session.completed_stages or []):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Debes completar el onboarding antes de crear una sesión de consejo.",
        )
    # Solo se exige el perfil de empresa. Los KPIs con valor NO bloquean: el Consejo sesiona
    # con el Roadmap, las tareas y los documentos; muchas empresas familiares no miden formalmente.
    faltantes = missing_company_profile(session.memory_buffer)
    if faltantes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Faltan datos de tu empresa: " + "; ".join(faltantes)
            + ". Complétalos en la sección Datos antes de crear una sesión de consejo.",
        )
    return session


async def _get_board_session_or_404(
    board_session_id: uuid.UUID, user_id: str, db: AsyncSession
) -> BoardSession:
    result = await db.execute(
        select(BoardSession)
        .where(
            BoardSession.id == board_session_id,
            BoardSession.user_id == user_id,
        )
        .options(selectinload(BoardSession.messages), selectinload(BoardSession.documents))
    )
    bs = result.scalar_one_or_none()
    if not bs:
        raise HTTPException(status_code=404, detail="Sesión de consejo no encontrada.")
    return bs


# ── GET /board-sessions/{id}/acta/pdf ─────────────────────────────────────────
# Acta HISTÓRICA por sesión: foto inmutable del acta congelada al PRIMER descargue.
# La cadena se construye una sola vez y se guarda en bs.acta_snapshot; los descargues
# siguientes reutilizan esa foto (no recomputan), con el periodo/fecha de LA SESIÓN.

@router.get("/{board_session_id}/acta/pdf")
async def get_session_acta_pdf(
    board_session_id: uuid.UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    bs = await _get_board_session_or_404(board_session_id, user_id, db)

    if bs.acta_snapshot is None:
        # CONGELAR ahora: la cadena se arma desde el plan activo del usuario.
        # build_orden_cadena vive en el router del annual_plan; se importa aquí dentro
        # para evitar cualquier import circular entre routers.
        from app.api.v1.annual_plan.router import build_orden_cadena

        plan_result = await db.execute(
            select(AnnualPlan)
            .where(AnnualPlan.user_id == user_id, AnnualPlan.status == "active")
            .order_by(AnnualPlan.created_at.desc())
            .limit(1)
        )
        plan = plan_result.scalar_one_or_none()
        if plan is None:
            raise HTTPException(status_code=404, detail="No hay plan generado.")

        cadena = await build_orden_cadena(plan, user_id, db)
        if not cadena.aprobado:
            raise HTTPException(
                status_code=404,
                detail="Aprueba tu Plan anual para generar el acta.",
            )

        periodo_label = _periodo_label(bs.period_year, bs.period_month)
        fecha_iso = (bs.completed_at or datetime.now(timezone.utc)).date().isoformat()
        bs.acta_snapshot = {
            "cadena": cadena.model_dump(),
            "periodo_label": periodo_label,
            "fecha_iso": fecha_iso,
            "generated_at": datetime.now(timezone.utc).isoformat(),
        }
        flag_modified(bs, "acta_snapshot")
        await db.commit()

    company_name = None
    try:
        onb = await db.execute(
            select(OnboardingSession).where(OnboardingSession.user_id == user_id)
            .order_by(OnboardingSession.created_at.desc()).limit(1)
        )
        onboarding = onb.scalar_one_or_none()
        mb = (onboarding.memory_buffer if onboarding else {}) or {}
        company_name = (mb.get("company") or {}).get("name")
    except Exception:
        company_name = None

    logo = await get_logo_bytes(user_id, db)
    snap = bs.acta_snapshot
    # Los acuerdos NO se congelan con la foto: el dueño acepta o descarta las sugerencias después
    # de la sesión, y el acta debe decir lo que decidió (o «Pendiente de decisión»).
    conclusion = bs.conclusion or {}
    consejeros = [a for a in _ORDEN_CONSEJEROS if a in (bs.agent_analyses or {})]
    if bs.agent_critiques:  # el Independiente (Retador) aplicó su pre-mortem
        consejeros.append("Retador")
    sesion = {
        "consejeros": consejeros,
        "acuerdos": await _acuerdos_de_sesion(db, bs.id),
        "revision_puntos": conclusion.get("revision_puntos") or [],
        "conclusion": conclusion.get("conclusion") or "",
        "avance_roadmap": conclusion.get("avance_roadmap") or "",
        "riesgos": conclusion.get("riesgos") or [],
        "documentos": (await db.execute(
            select(Document.filename)
            .where(Document.board_session_id == bs.id)
            .order_by(Document.created_at)
        )).scalars().all(),
    }
    pdf = build_acta_pdf(
        snap["cadena"], company_name, snap["periodo_label"], snap["fecha_iso"], logo, sesion=sesion
    )
    return Response(
        content=pdf, media_type="application/pdf",
        headers={
            "Content-Disposition":
                f'attachment; filename="acta-{bs.period_year}-{bs.period_month:02d}.pdf"'
        },
    )


# ── POST /board-sessions ──────────────────────────────────────────────────────

@router.post("", response_model=BoardSessionSummary, status_code=status.HTTP_201_CREATED)
async def create_board_session(
    body: BoardSessionCreate,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Crea una nueva sesión de consejo para el periodo indicado."""
    onboarding = await _get_onboarding_or_404(user_id, db)

    # Verificar que no exista ya una sesión para ese periodo
    existing = await db.execute(
        select(BoardSession).where(
            BoardSession.onboarding_session_id == onboarding.id,
            BoardSession.period_year == body.period_year,
            BoardSession.period_month == body.period_month,
        )
    )
    if existing.scalar_one_or_none():
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe una sesión para {_periodo_label(body.period_year, body.period_month)}.",
        )

    bs = BoardSession(
        onboarding_session_id=onboarding.id,
        user_id=user_id,
        period_year=body.period_year,
        period_month=body.period_month,
        status="draft",
        profile_snapshot=dict(onboarding.memory_buffer or {}),
        governance_score_snapshot=onboarding.governance_score,
    )
    db.add(bs)
    await db.flush()
    await db.commit()

    return BoardSessionSummary(
        board_session_id=str(bs.id),
        onboarding_session_id=str(onboarding.id),
        period_year=bs.period_year,
        period_month=bs.period_month,
        period_label=_periodo_label(bs.period_year, bs.period_month),
        status=bs.status,
        governance_score_snapshot=bs.governance_score_snapshot,
        document_count=0,
        message_count=0,
        created_at=bs.created_at or datetime.now(timezone.utc),
    )


# ── GET /board-sessions ───────────────────────────────────────────────────────

@router.get("", response_model=list[BoardSessionSummary])
async def list_board_sessions(
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Lista todas las sesiones de consejo del usuario, más recientes primero."""
    result = await db.execute(
        select(BoardSession)
        .where(BoardSession.user_id == user_id)
        .order_by(BoardSession.period_year.desc(), BoardSession.period_month.desc())
        .options(selectinload(BoardSession.messages), selectinload(BoardSession.documents))
    )
    sessions = result.scalars().all()
    return [
        BoardSessionSummary(
            board_session_id=str(bs.id),
            onboarding_session_id=str(bs.onboarding_session_id),
            period_year=bs.period_year,
            period_month=bs.period_month,
            period_label=_periodo_label(bs.period_year, bs.period_month),
            status=bs.status,
            governance_score_snapshot=bs.governance_score_snapshot,
            document_count=len(bs.documents) if bs.documents else 0,
            message_count=len(bs.messages) if bs.messages else 0,
            created_at=bs.created_at,
        )
        for bs in sessions
    ]


# ── GET /board-sessions/{id} ──────────────────────────────────────────────────

@router.get("/{board_session_id}", response_model=BoardSessionDetail)
async def get_board_session(
    board_session_id: uuid.UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Retorna el detalle completo de una sesión incluyendo análisis y mensajes."""
    bs = await _get_board_session_or_404(board_session_id, user_id, db)
    messages = [
        ChatMessageOut(
            message_id=str(m.id),
            role=m.role,
            agent=m.agent,
            content=m.content,
            created_at=m.created_at,
        )
        for m in (bs.messages or [])
    ]
    return BoardSessionDetail(
        board_session_id=str(bs.id),
        onboarding_session_id=str(bs.onboarding_session_id),
        period_year=bs.period_year,
        period_month=bs.period_month,
        period_label=_periodo_label(bs.period_year, bs.period_month),
        status=bs.status,
        kpi_snapshot=bs.kpi_snapshot,
        agent_analyses=normalize_agent_analyses(bs.agent_analyses),
        conclusion=await _conclusion_out(db, bs),
        governance_score_snapshot=bs.governance_score_snapshot,
        messages=messages,
        created_at=bs.created_at,
        completed_at=bs.completed_at,
    )


# ── POST /board-sessions/{id}/kpis ────────────────────────────────────────────

@router.post("/{board_session_id}/kpis")
async def submit_period_kpis(
    board_session_id: uuid.UUID,
    body: BoardSessionKPIsInput,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Guarda los KPIs del periodo en el snapshot de la sesión."""
    bs = await _get_board_session_or_404(board_session_id, user_id, db)

    # Obtener perfil base para templates
    onboarding_result = await db.execute(
        select(OnboardingSession).where(OnboardingSession.id == bs.onboarding_session_id)
    )
    onboarding = onboarding_result.scalar_one_or_none()
    buf = onboarding.memory_buffer if onboarding else {}

    from app.services.ai.kpi_engine import build_kpi_templates, process_kpi_values
    templates = build_kpi_templates(buf)
    results, alerts = process_kpi_values(templates, body.kpis, buf)

    from app.services.ai.kpi_engine import build_etapa5_memory
    bs.kpi_snapshot = build_etapa5_memory(results, alerts)
    bs.status = "active"

    await db.flush()
    await db.commit()

    return {
        "board_session_id": str(bs.id),
        "kpi_count": len(results),
        "alert_count": len(alerts),
        "alerts": alerts,
        "status": bs.status,
    }


async def _conclusion_out(db: AsyncSession, bs: BoardSession) -> dict | None:
    """
    La conclusión del Consejo, con sus acuerdos hidratados desde los `Compromiso` reales
    (id, responsable y estatus vivos), no desde el texto que produjo la IA: el dueño edita
    esos compromisos y la pantalla debe mostrar lo que hay hoy, no lo que se acordó ayer.
    """
    if not bs.conclusion:
        return None
    return {**bs.conclusion, "acuerdos": await _acuerdos_de_sesion(db, bs.id)}


async def _acuerdos_de_sesion(db: AsyncSession, board_session_id) -> list[dict]:
    """Los acuerdos de la sesión (sugeridos, aceptados y descartados), en el orden en que se crearon."""
    rows = (await db.execute(
        select(Compromiso)
        .where(Compromiso.board_session_id == board_session_id)
        .order_by(Compromiso.created_at)
    )).scalars().all()
    return [acuerdo_dict(c) for c in rows]


# ── POST /board-sessions/{id}/analyse ────────────────────────────────────────

@router.post("/{board_session_id}/analyse")
async def run_analyses(
    board_session_id: uuid.UUID,
    body: AnalysisRequest,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Ejecuta el análisis de los agentes solicitados con el contexto del periodo."""
    bs = await _get_board_session_or_404(board_session_id, user_id, db)

    invalid = set(body.agents) - VALID_AGENTS
    if invalid:
        raise HTTPException(status_code=400, detail=f"Agentes no válidos: {', '.join(invalid)}")

    # Obtener perfil base
    onboarding_result = await db.execute(
        select(OnboardingSession).where(OnboardingSession.id == bs.onboarding_session_id)
    )
    onboarding = onboarding_result.scalar_one_or_none()
    memory_buffer = onboarding.memory_buffer if onboarding else {}

    # Historial de análisis anteriores para contexto
    history_result = await db.execute(
        select(BoardSession)
        .where(
            BoardSession.onboarding_session_id == bs.onboarding_session_id,
            BoardSession.id != bs.id,
            BoardSession.agent_analyses.isnot(None),
        )
        .order_by(BoardSession.period_year.desc(), BoardSession.period_month.desc())
        .limit(3)
    )
    past_sessions = history_result.scalars().all()
    previous_analyses = [
        {
            "period": _periodo_label(s.period_year, s.period_month),
            "summary": (s.agent_analyses or {}).get(agent, {}).get("summary", ""),
        }
        for s in past_sessions
        for agent in body.agents
        if (s.agent_analyses or {}).get(agent)
    ]

    # Board pack de la sesión: se lee ANTES de cerrar la conexión (la descarga de los
    # bytes va después, ya sin DB abierta).
    docs_result = await db.execute(
        select(Document)
        .where(Document.board_session_id == bs.id)
        .order_by(Document.created_at.desc())
    )
    board_docs = [
        {
            "s3_key": d.s3_key,
            "filename": d.filename,
            "document_type": d.document_type,
            "label": (
                f"Documento «{d.filename}» "
                f"({DOCUMENT_TYPE_LABELS.get(d.document_type, d.document_type)}) "
                "subido para esta sesión de consejo."
            ),
        }
        for d in docs_result.scalars().all()
    ]
    # Repositorio de la empresa ("Mis consejeros"): también llega a cada consejero según su
    # competencia. Va DESPUÉS de los de la sesión: con el tope por agente, ganan los de hoy.
    repo_result = await db.execute(
        select(Document)
        .where(Document.user_id == user_id, Document.board_session_id.is_(None))
        .order_by(Document.created_at.desc())
        .limit(_MAX_DOCS_REPOSITORIO)
    )
    board_docs += [
        {
            "s3_key": d.s3_key,
            "filename": d.filename,
            "document_type": d.document_type,
            "label": (
                f"Documento «{d.filename}» "
                f"({DOCUMENT_TYPE_LABELS.get(d.document_type, d.document_type)}) "
                f"del repositorio de la empresa, subido el {d.created_at:%d/%m/%Y}."
            ),
        }
        for d in repo_result.scalars().all()
    ]
    # Se clasifican aquí, pero los topes (nº de documentos y bytes) y la nota se aplican
    # POR AGENTE, después del ruteo: si no, 8 láminas de hoy dejan al CFO sin el estado
    # financiero de ayer, y el CSO recibe avisos sobre documentos que no son de su competencia.
    readable_board_docs, unreadable_board_docs = classify_docs(board_docs)

    # El ROADMAP es el documento rector: el Consejo evalúa a la empresa CONTRA su plan,
    # no en abstracto. Se lee aquí (antes de cerrar la conexión) y se pasa a cada consejero.
    plan_result = await db.execute(
        select(AnnualPlan)
        .where(AnnualPlan.user_id == user_id, AnnualPlan.status == "active")
        .order_by(AnnualPlan.created_at.desc())
        .limit(1)
    )
    plan = plan_result.scalar_one_or_none()
    roadmap = dict(plan.roadmap) if (plan and plan.roadmap) else None
    if roadmap is not None:
        # El agente debe saber si lo lee en firme o si el dueño aún lo está revisando.
        roadmap["_status"] = getattr(plan, "roadmap_status", "borrador")

    # AVANCE DEL PLAN: el Consejo evalúa cómo van las tareas, no solo los documentos. Se carga
    # aquí (antes de cerrar la conexión) y se pasa a la deliberación como bloque de texto.
    avance_tareas: str | None = None
    if plan is not None:
        mres = await db.execute(
            select(MonthlyPlan)
            .where(MonthlyPlan.annual_plan_id == plan.id)
            .order_by(MonthlyPlan.month_index)
            .options(selectinload(MonthlyPlan.objectives))
        )
        plan_months = list(mres.scalars().all())
        plan_obj_ids = [o.id for m in plan_months for o in m.objectives]
        tasks_by_obj: dict = {}
        if plan_obj_ids:
            # Solo las tareas DENTRO del plan (incluida=True): las que el usuario
            # dejó fuera al aprobar no cuentan para el avance que ve el Consejo.
            tres = await db.execute(
                select(ActionTask)
                .where(ActionTask.objective_id.in_(plan_obj_ids), ActionTask.incluida.is_(True))
                .order_by(ActionTask.order_index)
            )
            for t in tres.scalars().all():
                tasks_by_obj.setdefault(t.objective_id, []).append(t)
        # El periodo que se evalúa es el DE LA SESIÓN (sesionar agosto revisa las tareas de
        # agosto, o de su trimestre/semestre), no el mes de hoy. "Todo el plan" (mes 0) o un
        # periodo fuera del plan → el periodo en curso.
        active_index = next(
            (m.month_index for m in plan_months
             if m.period_year == bs.period_year and m.period_month == bs.period_month),
            compute_active_month_index(
                plan.start_date, date.today(), total_months=(plan.horizon_years or 1) * 12),
        )
        plan_task_ids = [t.id for ts in tasks_by_obj.values() for t in ts]
        evidencias_por_tarea: dict = {}
        if plan_task_ids:
            eres = await db.execute(
                select(Evidence.action_task_id, func.count(Evidence.id))
                .where(Evidence.action_task_id.in_(plan_task_ids))
                .group_by(Evidence.action_task_id)
            )
            evidencias_por_tarea = dict(eres.all())
        avance_tareas = _format_avance_tareas(
            plan_months, tasks_by_obj, active_index, evidencias_por_tarea, plan.periodicidad)

    # VALIDACIÓN DE EVIDENCIAS: el Consejo (Auditor) lee la evidencia de las tareas del periodo y
    # valida cada una. Alcance acotado por costo: las tareas del mes activo + las arrastradas que
    # estén `completada` o `en_progreso`. Se cargan aquí (con sus evidencias) ANTES de cerrar la
    # conexión; la descarga de bytes y el LLM van después, ya sin DB abierta.
    validacion_candidates: list[dict] = []
    if plan is not None:
        cand_tasks: list[ActionTask] = []
        periodo_activo = periodo_de_mes(active_index, plan.periodicidad)
        for m in plan_months:
            if periodo_de_mes(m.month_index, plan.periodicidad) == periodo_activo:
                cand_tasks.extend(t for o in m.objectives for t in tasks_by_obj.get(o.id, []))
        for m in plan_months:
            if periodo_de_mes(m.month_index, plan.periodicidad) < periodo_activo:
                for o in m.objectives:
                    for t in tasks_by_obj.get(o.id, []):
                        if t.status in ("completada", "en_progreso"):
                            cand_tasks.append(t)
        # Dedupe por id, conservando el orden (una tarea del mes actual no se repite como arrastrada).
        seen: set = set()
        cand_tasks = [t for t in cand_tasks if not (t.id in seen or seen.add(t.id))]

        if cand_tasks:
            ev_res = await db.execute(
                select(Evidence)
                .where(Evidence.action_task_id.in_([t.id for t in cand_tasks]))
                .order_by(Evidence.created_at.desc())
            )
            ev_by_task: dict = {}
            for e in ev_res.scalars().all():
                ev_by_task.setdefault(e.action_task_id, []).append(e)
            for t in cand_tasks:
                validacion_candidates.append({
                    "task_id": str(t.id),
                    "title": t.title,
                    "status": t.status,
                    "required_doc": t.required_doc,
                    "description": t.description,
                    "evidences": [
                        {"s3_key": e.s3_key, "filename": e.filename, "size_bytes": e.size_bytes}
                        for e in ev_by_task.get(t.id, [])
                    ],
                })

    # CONTINUIDAD: la sesión arrastra los acuerdos ADOPTADOS y abiertos del usuario (también los
    # que el dueño ya aceptó en esta misma sesión, si se vuelve a analizar: así no se re-sugieren).
    # Aquí NO se tocan (la gestión real vive en el módulo pm): solo se le dan al Consejo como
    # contexto para que revise su cumplimiento y decida si los mantiene, reprograma o cierra.
    # Las sugerencias que nadie ha decidido no son acuerdos: no entran.
    prev_rows = (await db.execute(
        select(Compromiso).where(
            Compromiso.user_id == user_id,
            Compromiso.board_session_id.isnot(None),
            Compromiso.status.notin_([*CERRADOS, *NO_ADOPTADOS]),
        ).order_by(Compromiso.created_at)
    )).scalars().all()
    acuerdos_previos = _format_acuerdos_previos(prev_rows, date.today())
    # Lo que el dueño descartó (los más recientes): el Consejo no debe volver a sugerirlo igual.
    descartados_rows = (await db.execute(
        select(Compromiso).where(
            Compromiso.user_id == user_id,
            Compromiso.board_session_id.isnot(None),
            Compromiso.status == DESCARTADO,
        ).order_by(Compromiso.created_at.desc()).limit(_MAX_DESCARTADOS)
    )).scalars().all()
    acuerdos_descartados = "\n".join(f"  - {c.descripcion}" for c in reversed(descartados_rows)) or None

    # Snapshot de campos necesarios y liberar la conexión a DB ANTES de los LLM calls.
    # Las 12 llamadas a Claude (4 agentes × 3 fases) pueden tomar minutos; mantener la
    # conexión abierta dispara el statement timeout de Supabase (QueryCanceledError).
    kpi_snapshot = bs.kpi_snapshot
    period_year  = bs.period_year
    period_month = bs.period_month
    analyses  = dict(bs.agent_analyses or {})
    critiques = dict(bs.agent_critiques or {})
    bs_id     = bs.id
    await db.commit()
    await db.close()

    # Descargar los bytes de los documentos legibles. Si uno falla, se ignora (no rompe la sesión).
    import anyio
    ready_docs: list[dict] = []
    for d in readable_board_docs:
        raw = await anyio.to_thread.run_sync(lambda k=d["s3_key"]: download_from_storage(k))
        if raw is None:
            continue
        ready_docs.append({
            "filename": d["filename"],
            "document_type": d["document_type"],
            "kind": d["kind"],
            "media_type": d["media_type"],
            "size_bytes": len(raw),
            "data": base64.b64encode(raw).decode("ascii"),
            "label": d["label"],
        })

    async def _pipeline(agent: str, docs: list[dict], note: str) -> tuple[dict, dict]:
        """Análisis inicial → crítica del Challenger → revisión, para UN agente."""
        initial = await anyio.to_thread.run_sync(
            lambda: run_agent_analysis(
                agent=agent,
                memory_buffer=memory_buffer,
                kpi_snapshot=kpi_snapshot,
                period_year=period_year,
                period_month=period_month,
                previous_analyses=previous_analyses,
                documents=docs,
                documents_note=note,
                roadmap=roadmap,
                avance_tareas=avance_tareas,
            )
        )
        critique = await anyio.to_thread.run_sync(
            lambda: run_challenger_critique(
                agent=agent,
                initial_analysis=initial,
                memory_buffer=memory_buffer,
                kpi_snapshot=kpi_snapshot,
                period_year=period_year,
                period_month=period_month,
            )
        )
        revised = await anyio.to_thread.run_sync(
            lambda: run_agent_revision(
                agent=agent,
                initial_analysis=initial,
                critique=critique,
                memory_buffer=memory_buffer,
                kpi_snapshot=kpi_snapshot,
                period_year=period_year,
                period_month=period_month,
                previous_analyses=previous_analyses,
            )
        )
        return revised, critique

    # Los consejeros trabajan EN PARALELO (antes uno tras otro: la sesión tardaba ~4×).
    # Sin conexión a DB activa; las llamadas son sync en hilos y el event loop sigue libre.
    # Un agente que revienta (PDF corrupto, cifrado, >100 páginas → BadRequestError de
    # Anthropic) NO puede tumbar la sesión entera ni tirar a la basura lo que los demás
    # consejeros ya produjeron: se aísla, se reintenta sin documentos y, si aún así falla,
    # cae a un placeholder que le dice al dueño qué revisar.
    async def _agente(agent: str) -> tuple[str, dict, dict]:
        agent_types = AGENT_DOC_TYPES.get(agent, set())
        agent_docs, agent_note = select_for_agent(
            [d for d in ready_docs if d["document_type"] in agent_types],
            [d for d in unreadable_board_docs if d["document_type"] in agent_types],
        )
        try:
            revised, critique = await _pipeline(agent, agent_docs, agent_note)
            return agent, {**revised, "_challenger_applied": True}, critique
        except Exception:
            _log.exception("pipeline del agente %s falló (con %d documentos)", agent, len(agent_docs))

        if agent_docs:
            # Segundo intento SIN documentos: el dueño al menos obtiene su análisis, aunque
            # el consejero no haya podido leer los papeles.
            try:
                revised, critique = await _pipeline(agent, [], _NOTA_SIN_DOCUMENTOS)
                return agent, {**revised, "_challenger_applied": True, "_documentos_omitidos": True}, critique
            except Exception:
                _log.exception("reintento sin documentos del agente %s también falló", agent)

        return agent, failed_agent_analysis(agent, period_year, period_month), {}

    # Validación de la evidencia del periodo (el Auditor): no depende de los análisis, así que
    # corre a la par. Si falla, la deliberación y los acuerdos se guardan IGUAL.
    async def _validar() -> dict:
        try:
            return await _validar_evidencias_del_periodo(validacion_candidates, memory_buffer)
        except Exception:
            _log.exception("la validación de evidencias del periodo falló; la sesión continúa sin ella")
            return {}

    resultados_agentes, validaciones = await asyncio.gather(
        asyncio.gather(*(_agente(a) for a in body.agents)),
        _validar(),
    )
    for agent, analisis, critica in resultados_agentes:
        analyses[agent] = analisis
        critiques[agent] = critica

    # ── La deliberación: cuatro opiniones → UNA conclusión del Consejo ────────────
    # No es un resumen de resúmenes: es la postura del órgano, con sus acuerdos. Si la
    # deliberación falla, la sesión NO se pierde: quedan los análisis de los consejeros.
    conclusion: dict | None = None
    try:
        conclusion = await anyio.to_thread.run_sync(
            lambda: run_deliberacion(
                analyses=analyses,
                critiques=critiques,
                roadmap=roadmap,
                memory_buffer=memory_buffer,
                kpi_snapshot=kpi_snapshot,
                period_year=period_year,
                period_month=period_month,
                documents_note=_NOTA_SIN_DOCUMENTOS if not ready_docs else "",
                avance_tareas=avance_tareas,
                acuerdos_previos=acuerdos_previos,
                acuerdos_descartados=acuerdos_descartados,
            )
        )
    except Exception:
        _log.exception("la deliberación del Consejo falló; se conservan los análisis individuales")

    # Abrir una nueva sesión de DB para persistir los resultados
    from app.db.session import AsyncSessionLocal
    from sqlalchemy.orm.attributes import flag_modified
    async with AsyncSessionLocal() as new_db:
        refreshed = await new_db.get(BoardSession, bs_id)
        if refreshed is None:
            raise HTTPException(status_code=404, detail="Sesión no encontrada al persistir.")
        refreshed.agent_analyses = analyses
        refreshed.agent_critiques = critiques
        flag_modified(refreshed, "agent_analyses")
        flag_modified(refreshed, "agent_critiques")

        if conclusion is not None:
            refreshed.conclusion = conclusion
            flag_modified(refreshed, "conclusion")
            # Los acuerdos se guardan como SUGERENCIAS (status «sugerido», con su explicación):
            # el dueño decide cuáles adopta. Re-analizar la sesión reemplaza solo las sugerencias
            # que nadie ha decidido; lo que el dueño ya aceptó o descartó se respeta.
            await new_db.execute(
                delete(Compromiso).where(
                    Compromiso.board_session_id == bs_id, Compromiso.status == SUGERIDO,
                )
            )
            for a in (conclusion.get("acuerdos") or []):
                new_db.add(Compromiso(
                    user_id=user_id,
                    descripcion=a["texto"],
                    responsable_nombre=a.get("responsable_sugerido") or None,
                    responsable_email=None,   # lo pone el dueño: la IA no conoce a su gente
                    fecha_compromiso=fecha_o_none(a.get("fecha_sugerida")),
                    status=SUGERIDO,
                    token=secrets.token_urlsafe(16),
                    avances=[],
                    board_session_id=bs_id,
                    prioridad=a.get("prioridad") or "media",
                    pilar=a.get("pilar") or None,
                    racional=a.get("por_que") or a.get("racional") or None,
                    source=source_de_sugerencia(bs_id, a),
                ))

        # Persistir la validación en cada tarea afectada. Idempotente: re-sesionar sobrescribe.
        if validaciones:
            validated_at = datetime.now(timezone.utc).isoformat()
            task_rows = (await new_db.execute(
                select(ActionTask).where(
                    ActionTask.id.in_([uuid.UUID(tid) for tid in validaciones])
                )
            )).scalars().all()
            for t in task_rows:
                v = validaciones.get(str(t.id))
                if not v:
                    continue
                t.validacion = {
                    **{k: v[k] for k in _CAMPOS_VEREDICTO if k in v},
                    "motivo": v.get("motivo", ""),
                    "validated_at": validated_at,
                    "board_session_id": str(bs_id),
                }
                flag_modified(t, "validacion")

        await new_db.commit()
        await new_db.refresh(refreshed)
        conclusion_out = await _conclusion_out(new_db, refreshed)

    return {
        "board_session_id": str(bs_id),
        "agents_analysed": body.agents,
        "analyses": normalize_agent_analyses(analyses),
        "conclusion": conclusion_out,
    }


# ── POST /board-sessions/{id}/chat ───────────────────────────────────────────

@router.post("/{board_session_id}/chat", response_model=ChatMessageOut)
async def send_chat_message(
    board_session_id: uuid.UUID,
    body: ChatMessageInput,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Envía un mensaje al agente especificado y devuelve su respuesta."""
    bs = await _get_board_session_or_404(board_session_id, user_id, db)

    target_agent = body.agent or "CFO"
    if target_agent not in VALID_AGENTS:
        raise HTTPException(status_code=400, detail=f"Agente '{target_agent}' no válido.")

    # Guardar mensaje del usuario
    user_msg = ChatMessage(
        board_session_id=board_session_id,
        user_id=user_id,
        role="user",
        agent=None,
        content=body.content,
    )
    db.add(user_msg)
    await db.flush()

    # Obtener perfil base y historial
    onboarding_result = await db.execute(
        select(OnboardingSession).where(OnboardingSession.id == bs.onboarding_session_id)
    )
    onboarding = onboarding_result.scalar_one_or_none()
    memory_buffer = onboarding.memory_buffer if onboarding else {}

    history = [
        {"role": m.role, "content": m.content, "agent": m.agent}
        for m in (bs.messages or [])
        if m.id != user_msg.id
    ]

    # Llamar al agente
    reply_text = run_agent_chat(
        agent=target_agent,
        user_message=body.content,
        memory_buffer=memory_buffer,
        kpi_snapshot=bs.kpi_snapshot,
        chat_history=history,
        period_year=bs.period_year,
        period_month=bs.period_month,
    )

    # Guardar respuesta del agente
    agent_msg = ChatMessage(
        board_session_id=board_session_id,
        user_id=user_id,
        role="assistant",
        agent=target_agent,
        content=reply_text,
    )
    db.add(agent_msg)
    await db.flush()
    await db.commit()

    return ChatMessageOut(
        message_id=str(agent_msg.id),
        role="assistant",
        agent=target_agent,
        content=reply_text,
        created_at=agent_msg.created_at,
    )


# ── POST /board-sessions/{id}/chat/stream ────────────────────────────────────

@router.post("/{board_session_id}/chat/stream")
async def send_chat_message_stream(
    board_session_id: uuid.UUID,
    body: ChatMessageInput,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """
    Igual que /chat pero retorna la respuesta del agente como un stream
    text/plain, para que el frontend pueda mostrarla apareciendo en tiempo real.
    """
    from fastapi.responses import StreamingResponse

    bs = await _get_board_session_or_404(board_session_id, user_id, db)
    target_agent = body.agent or "CFO"
    if target_agent not in VALID_AGENTS:
        raise HTTPException(status_code=400, detail=f"Agente '{target_agent}' no válido.")

    # Guardar mensaje del usuario
    user_msg = ChatMessage(
        board_session_id=board_session_id,
        user_id=user_id,
        role="user",
        agent=None,
        content=body.content,
    )
    db.add(user_msg)
    await db.flush()

    # Capturar historial y contexto ANTES de cerrar la transacción
    onboarding_result = await db.execute(
        select(OnboardingSession).where(OnboardingSession.id == bs.onboarding_session_id)
    )
    onboarding = onboarding_result.scalar_one_or_none()
    memory_buffer = onboarding.memory_buffer if onboarding else {}

    history = [
        {"role": m.role, "content": m.content, "agent": m.agent}
        for m in (bs.messages or [])
        if m.id != user_msg.id
    ]

    # Snapshot de campos a usar dentro del generador
    period_year = bs.period_year
    period_month = bs.period_month
    kpi_snapshot = bs.kpi_snapshot
    bs_id = board_session_id

    # Commit del mensaje del usuario antes de empezar el stream
    await db.commit()

    async def event_generator():
        from app.db.session import AsyncSessionLocal
        accumulated = ""
        try:
            async for chunk in run_agent_chat_stream(
                agent=target_agent,
                user_message=body.content,
                memory_buffer=memory_buffer,
                kpi_snapshot=kpi_snapshot,
                chat_history=history,
                period_year=period_year,
                period_month=period_month,
            ):
                accumulated += chunk
                yield chunk
        finally:
            # Persistir la respuesta del agente cuando termine el stream
            if accumulated:
                async with AsyncSessionLocal() as new_db:
                    agent_msg = ChatMessage(
                        board_session_id=bs_id,
                        user_id=user_id,
                        role="assistant",
                        agent=target_agent,
                        content=accumulated,
                    )
                    new_db.add(agent_msg)
                    await new_db.commit()

    return StreamingResponse(
        event_generator(),
        media_type="text/plain; charset=utf-8",
        headers={"X-Accel-Buffering": "no", "Cache-Control": "no-cache"},
    )


# ── GET /board-sessions/{id}/chat ────────────────────────────────────────────

@router.get("/{board_session_id}/chat", response_model=list[ChatMessageOut])
async def get_chat_history(
    board_session_id: uuid.UUID,
    user_id: str = Depends(get_current_user_id),
    db: AsyncSession = Depends(get_db),
):
    """Retorna el historial completo del chat de la sesión."""
    bs = await _get_board_session_or_404(board_session_id, user_id, db)
    return [
        ChatMessageOut(
            message_id=str(m.id),
            role=m.role,
            agent=m.agent,
            content=m.content,
            created_at=m.created_at,
        )
        for m in (bs.messages or [])
    ]
