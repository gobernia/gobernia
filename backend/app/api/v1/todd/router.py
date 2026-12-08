import asyncio
import json
import logging
from datetime import datetime, timezone

import uuid

from fastapi import APIRouter, Depends, File, Response, HTTPException, UploadFile
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm.attributes import flag_modified
import anyio

from app.core.dependencies import get_current_user_id, get_db
from app.db.session import AsyncSessionLocal
from app.models.todd_session import ToddSession
from app.models.onboarding_session import OnboardingSession
from app.models.diagnostico_estrategico import DiagnosticoEstrategico
from app.services.ai.citas import sin_citas
from app.schemas.todd import ToddTurnIn, ToddTurnOut, ToddSessionOut, ToddMessage, ToddEditIn
from app.schemas.todd import ToddMetasOut, ToddMetasIn, FodaOut
from app.services.ai.todd.agent import run_todd_turn, run_todd_edit, state_to_memory_buffer
from app.services.ai.todd.externo import run_externo_turn, run_externo_edit, generar_metas
from app.services.ai import planeacion as plan_svc
from app.api.v1.onboarding.etapa7 import _validate_file
from app.models.document import Document
from app.services.documents.storage import generate_storage_key, upload_to_storage

router = APIRouter()
_log = logging.getLogger(__name__)


async def _current(user_id: str, db: AsyncSession, phase: str = "interno") -> ToddSession | None:
    return (await db.execute(
        select(ToddSession).where(ToddSession.user_id == user_id, ToddSession.phase == phase)
        .order_by(ToddSession.created_at.desc())
    )).scalar_one_or_none()


async def _onboarding(user_id: str, db: AsyncSession) -> OnboardingSession | None:
    return (await db.execute(
        select(OnboardingSession).where(OnboardingSession.user_id == user_id)
        .order_by(OnboardingSession.created_at.desc())
    )).scalars().first()


async def _planeacion(user_id: str, db: AsyncSession) -> dict | None:
    """El resumen de la planeación estratégica que el dueño subió en la entrevista (o None)."""
    onb = await _onboarding(user_id, db)
    return plan_svc.planeacion_de(onb.memory_buffer if onb else None)


def _mensaje_de_todd(turn: dict) -> dict:
    """El turno de Todd como se guarda en el transcript. Si ofreció subir la planeación, se anota:
    así el botón sigue a la vista al volver a la página."""
    m = {"role": "todd", "text": turn["message"], "options": turn["options"]}
    if turn.get("subir_planeacion"):
        m["subir_planeacion"] = True
    return m


async def _diagnostico_ctx(user_id: str, db: AsyncSession) -> str:
    diag = (await db.execute(
        select(DiagnosticoEstrategico).where(DiagnosticoEstrategico.user_id == user_id)
        .order_by(DiagnosticoEstrategico.created_at.desc())
    )).scalars().first()
    c = (diag.content if diag else {}) or {}
    partes = []
    for s in (c.get("sections") or [])[:3]:
        if s.get("body"):
            partes.append(f"{s.get('title','')}: {sin_citas(s['body'])[:600]}")
    fd = c.get("fortalezas_debilidades") or {}
    if fd:
        partes.append("Hallazgos internos: " + json.dumps(fd, ensure_ascii=False)[:1200])
    return "\n".join(partes) or "(sin diagnóstico)"


@router.get("/onboarding/todd", response_model=ToddSessionOut)
async def get_todd(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db),
):
    sess = await _current(user_id, db)
    if sess is None:
        return Response(status_code=204)
    plan = await _planeacion(user_id, db)
    return ToddSessionOut(
        status=sess.status,
        messages=[ToddMessage(**m) for m in (sess.messages or [])],
        done=sess.status == "done",
        areas_cubiertas=list((sess.state or {}).get("areas_cubiertas") or []),
        planeacion_archivo=(plan or {}).get("archivo") or None,
    )


@router.post("/onboarding/todd/turn", response_model=ToddTurnOut)
async def todd_turn(
    body: ToddTurnIn,
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db),
):
    sess = await _current(user_id, db)
    if sess is None:
        sess = ToddSession(user_id=user_id, status="active", messages=[], state={})
        db.add(sess)
        await db.flush()

    messages = list(sess.messages or [])
    if body.answer:
        messages.append({"role": "user", "text": body.answer, "options": None})

    plan = await _planeacion(user_id, db)
    turn = await anyio.to_thread.run_sync(lambda: run_todd_turn(messages, sess.state or {}, planeacion=plan))

    messages.append(_mensaje_de_todd(turn))
    sess.messages = messages
    sess.state = turn["state"] or sess.state
    if turn["done"]:
        sess.status = "done"
    flag_modified(sess, "messages")
    flag_modified(sess, "state")
    await db.commit()

    return ToddTurnOut(
        message=turn["message"], options=turn["options"],
        input=turn["input"], done=turn["done"],
        areas_cubiertas=list((sess.state or {}).get("areas_cubiertas") or []),
        expects_detail=turn.get("expects_detail", False),
        subir_planeacion=turn.get("subir_planeacion", False),
    )


# ── Turnos EN VIVO: la pregunta llega mientras la IA termina el expediente ──────────────────
# Mismo turno, mismo guardado y mismo expediente que /turn; solo cambia que la pregunta se ve
# a los ~2 s en lugar de esperar a que la IA termine de reescribir el expediente (10+ s).

_SSE_HEADERS = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
_LATIDO_S = 10  # comentario SSE para que ningún proxy corte la conexión en una espera larga


def _sse(evento: str, datos) -> str:
    return f"event: {evento}\ndata: {json.dumps(datos, ensure_ascii=False)}\n\n"


async def _turno_en_vivo(user_id: str, answer: str | None, phase: str):
    """Eventos: 'pregunta' (lo visible del turno mientras se escribe), luego 'fin' con el turno
    ya guardado, o 'error'. Abre su propia sesión de base: la del endpoint se cierra antes de que
    termine una respuesta en streaming. Si la persona cierra la página a medias, no se guarda nada."""
    loop = asyncio.get_running_loop()
    cola: asyncio.Queue = asyncio.Queue()

    def avisar(campos: dict) -> None:  # corre en el hilo de la llamada a la IA
        loop.call_soon_threadsafe(cola.put_nowait, ("pregunta", campos))

    def terminado(tarea: asyncio.Future) -> None:
        if not tarea.cancelled():
            tarea.exception()  # la excepción se atiende abajo; esto evita el aviso de "nunca leída"
        cola.put_nowait(("listo", None))

    async with AsyncSessionLocal() as db:
        sess = await _current(user_id, db, phase=phase)
        if sess is None:
            sess = ToddSession(user_id=user_id, status="active", phase=phase, messages=[], state={})
            db.add(sess)
            await db.flush()
        ctx = await _diagnostico_ctx(user_id, db) if phase == "externo" else ""
        plan = await _planeacion(user_id, db) if phase != "externo" else None
        messages = list(sess.messages or [])
        if answer:
            messages.append({"role": "user", "text": answer, "options": None})
        state = sess.state or {}
        if phase == "externo":
            def correr():
                return run_externo_turn(messages, state, ctx, avisar)
        else:
            def correr():
                return run_todd_turn(messages, state, avisar, planeacion=plan)
        tarea = asyncio.ensure_future(anyio.to_thread.run_sync(correr))
        tarea.add_done_callback(terminado)

        while True:
            try:
                tipo, datos = await asyncio.wait_for(cola.get(), timeout=_LATIDO_S)
            except asyncio.TimeoutError:
                yield ": sigo\n\n"
                continue
            if tipo != "pregunta":
                break
            yield _sse("pregunta", datos)

        try:
            turn = tarea.result()
        except Exception:
            _log.exception("turno de Todd en vivo falló (%s)", phase)
            yield _sse("error", {"detail": "No se pudo generar la siguiente pregunta. Intenta de nuevo."})
            return

        messages.append(_mensaje_de_todd(turn) if phase != "externo"
                        else {"role": "todd", "text": turn["message"], "options": turn["options"]})
        sess.messages = messages
        sess.state = turn["state"] or sess.state
        if turn["done"]:
            sess.status = "done"
        flag_modified(sess, "messages")
        flag_modified(sess, "state")
        await db.commit()
        yield _sse("fin", ToddTurnOut(
            message=turn["message"], options=turn["options"], input=turn["input"], done=turn["done"],
            areas_cubiertas=list((sess.state or {}).get("areas_cubiertas") or []),
            expects_detail=turn.get("expects_detail", False),
            subir_planeacion=phase != "externo" and turn.get("subir_planeacion", False),
        ).model_dump())


@router.post("/onboarding/todd/turn/stream")
async def todd_turn_stream(body: ToddTurnIn, user_id: str = Depends(get_current_user_id)):
    """Como /onboarding/todd/turn, pero manda la pregunta mientras se escribe."""
    return StreamingResponse(_turno_en_vivo(user_id, body.answer, "interno"),
                             media_type="text/event-stream", headers=_SSE_HEADERS)


@router.post("/onboarding/todd/externo/turn/stream")
async def externo_turn_stream(body: ToddTurnIn, user_id: str = Depends(get_current_user_id)):
    """Como /onboarding/todd/externo/turn, pero manda la pregunta mientras se escribe."""
    return StreamingResponse(_turno_en_vivo(user_id, body.answer, "externo"),
                             media_type="text/event-stream", headers=_SSE_HEADERS)


@router.post("/onboarding/todd/edit", response_model=ToddTurnOut)
async def todd_edit(
    body: ToddEditIn,
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db),
):
    sess = await _current(user_id, db)
    if sess is None:
        raise HTTPException(status_code=404, detail="No hay entrevista activa.")
    messages = list(sess.messages or [])
    i = body.answer_index
    if i < 0 or i >= len(messages) or messages[i].get("role") != "user":
        raise HTTPException(status_code=400, detail="Índice de respuesta inválido.")

    corrected = [dict(m) for m in messages]
    corrected[i] = {"role": "user", "text": body.nueva_respuesta, "options": None}
    edited_question = messages[i - 1].get("text", "") if i > 0 else ""

    plan = await _planeacion(user_id, db)
    turn = await anyio.to_thread.run_sync(
        lambda: run_todd_edit(corrected, edited_question, body.nueva_respuesta, sess.state or {}, planeacion=plan)
    )

    if turn.get("reanudar_desde") == "rehacer":
        nuevos = corrected[: i + 1] + [_mensaje_de_todd(turn)]
    else:
        nuevos = corrected + [_mensaje_de_todd(turn)]

    sess.messages = nuevos
    sess.state = turn["state"] or sess.state
    flag_modified(sess, "messages")
    flag_modified(sess, "state")
    await db.commit()

    return ToddTurnOut(
        message=turn["message"], options=turn["options"],
        input=turn["input"], done=turn["done"],
        areas_cubiertas=list((sess.state or {}).get("areas_cubiertas") or []),
        expects_detail=turn.get("expects_detail", False),
    )


@router.get("/onboarding/todd/externo", response_model=ToddSessionOut)
async def get_externo(user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    sess = await _current(user_id, db, phase="externo")
    if sess is None:
        return Response(status_code=204)
    return ToddSessionOut(
        status=sess.status, messages=[ToddMessage(**m) for m in (sess.messages or [])],
        done=sess.status == "done",
        areas_cubiertas=list((sess.state or {}).get("areas_cubiertas") or []),
    )


@router.post("/onboarding/todd/externo/turn", response_model=ToddTurnOut)
async def externo_turn(body: ToddTurnIn, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    sess = await _current(user_id, db, phase="externo")
    if sess is None:
        sess = ToddSession(user_id=user_id, status="active", phase="externo", messages=[], state={})
        db.add(sess); await db.flush()
    ctx = await _diagnostico_ctx(user_id, db)
    messages = list(sess.messages or [])
    if body.answer:
        messages.append({"role": "user", "text": body.answer, "options": None})
    turn = await anyio.to_thread.run_sync(lambda: run_externo_turn(messages, sess.state or {}, ctx))
    messages.append({"role": "todd", "text": turn["message"], "options": turn["options"]})
    sess.messages = messages
    sess.state = turn["state"] or sess.state
    if turn["done"]:
        sess.status = "done"
    flag_modified(sess, "messages"); flag_modified(sess, "state")
    await db.commit()
    return ToddTurnOut(message=turn["message"], options=turn["options"], input=turn["input"],
                       done=turn["done"], areas_cubiertas=list((sess.state or {}).get("areas_cubiertas") or []),
                       expects_detail=turn.get("expects_detail", False))


@router.post("/onboarding/todd/externo/edit", response_model=ToddTurnOut)
async def externo_edit(body: ToddEditIn, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    sess = await _current(user_id, db, phase="externo")
    if sess is None:
        raise HTTPException(status_code=404, detail="No hay ronda externa activa.")
    messages = list(sess.messages or [])
    i = body.answer_index
    if i < 0 or i >= len(messages) or messages[i].get("role") != "user":
        raise HTTPException(status_code=400, detail="Índice de respuesta inválido.")
    ctx = await _diagnostico_ctx(user_id, db)
    corrected = [dict(m) for m in messages]
    corrected[i] = {"role": "user", "text": body.nueva_respuesta, "options": None}
    edited_question = messages[i - 1].get("text", "") if i > 0 else ""
    turn = await anyio.to_thread.run_sync(
        lambda: run_externo_edit(corrected, edited_question, body.nueva_respuesta, sess.state or {}, ctx))
    if turn.get("reanudar_desde") == "rehacer":
        nuevos = corrected[: i + 1] + [{"role": "todd", "text": turn["message"], "options": turn["options"]}]
    else:
        nuevos = corrected + [{"role": "todd", "text": turn["message"], "options": turn["options"]}]
    sess.messages = nuevos
    sess.state = turn["state"] or sess.state
    flag_modified(sess, "messages"); flag_modified(sess, "state")
    await db.commit()
    return ToddTurnOut(message=turn["message"], options=turn["options"], input=turn["input"],
                       done=turn["done"], areas_cubiertas=list((sess.state or {}).get("areas_cubiertas") or []),
                       expects_detail=turn.get("expects_detail", False))


@router.get("/onboarding/todd/metas", response_model=ToddMetasOut)
async def get_metas(user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    interno = await _current(user_id, db, phase="interno")
    externo = await _current(user_id, db, phase="externo")
    ctx = await _diagnostico_ctx(user_id, db)
    metas = await anyio.to_thread.run_sync(lambda: generar_metas(
        ctx, (interno.state if interno else {}) or {}, (externo.state if externo else {}) or {}))
    return ToddMetasOut(metas=metas)


@router.post("/onboarding/todd/metas")
async def save_metas(body: ToddMetasIn, user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    diag = (await db.execute(
        select(DiagnosticoEstrategico).where(DiagnosticoEstrategico.user_id == user_id)
        .order_by(DiagnosticoEstrategico.created_at.desc())
    )).scalars().first()
    if diag is None:
        raise HTTPException(status_code=404, detail="No hay diagnóstico.")
    externo = await _current(user_id, db, phase="externo")
    content = dict(diag.content or {})
    content["factores_externos"] = ((externo.state if externo else {}) or {}).get("factores_externos") or {}
    content["metas_orden"] = [str(m) for m in body.orden]
    content["foda_status"] = "generating"
    diag.content = content
    flag_modified(diag, "content")
    await db.commit()
    try:
        from app.tasks.foda_tasks import generate_foda_task
        generate_foda_task.delay(user_id)
    except Exception:
        content["foda_status"] = "failed"
        diag.content = content
        flag_modified(diag, "content")
        await db.commit()
    return {"ok": True}


@router.get("/onboarding/foda", response_model=FodaOut)
async def get_foda(user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    diag = (await db.execute(
        select(DiagnosticoEstrategico).where(DiagnosticoEstrategico.user_id == user_id)
        .order_by(DiagnosticoEstrategico.created_at.desc())
    )).scalars().first()
    if diag is None:
        raise HTTPException(status_code=404, detail="No hay análisis.")
    c = diag.content or {}
    return FodaOut(status=c.get("foda_status") or "none", foda=c.get("foda"),
                   metas=c.get("metas_orden") or [],
                   factores_externos=c.get("factores_externos") or {})


@router.get("/onboarding/foda/pdf")
async def get_foda_pdf(user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db)):
    diag = (await db.execute(
        select(DiagnosticoEstrategico).where(DiagnosticoEstrategico.user_id == user_id)
        .order_by(DiagnosticoEstrategico.created_at.desc())
    )).scalars().first()
    c = (diag.content if diag else {}) or {}
    foda = c.get("foda")
    if not foda or c.get("foda_status") != "active":
        raise HTTPException(status_code=404, detail="No hay matriz FODA disponible.")
    onb = (await db.execute(
        select(OnboardingSession).where(OnboardingSession.user_id == user_id)
        .order_by(OnboardingSession.created_at.desc())
    )).scalars().first()
    company_name = ((onb.memory_buffer if onb else {}) or {}).get("company", {}).get("name")
    from app.api.v1.company.service import get_logo_bytes
    logo = await get_logo_bytes(user_id, db)
    from app.services.pdf.foda_pdf import build_foda_pdf
    pdf = await anyio.to_thread.run_sync(
        lambda: build_foda_pdf(foda, c.get("metas_orden") or [], company_name, logo))
    return Response(content=pdf, media_type="application/pdf",
                    headers={"Content-Disposition": 'attachment; filename="matriz-foda.pdf"'})


@router.post("/onboarding/todd/planeacion")
async def subir_planeacion(
    file: UploadFile = File(...),
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db),
):
    """El dueño sube su planeación estratégica durante la entrevista. La IA la lee una vez y su
    resumen queda en memory_buffer["planeacion_estrategica"] (Todd, el diagnóstico, el FODA, el
    Roadmap y los consejeros lo toman de ahí). Si no es una planeación, no se guarda."""
    contenido = await file.read()
    _validate_file(file, contenido)
    archivo = file.filename or "planeacion-estrategica"
    if not plan_svc.se_puede_leer(archivo):
        raise HTTPException(status_code=400, detail=(
            "Ese formato no lo puedo leer. Súbela en PDF, Word (.docx), Excel (.xlsx) o PowerPoint (.pptx)."))
    try:
        plan = await anyio.to_thread.run_sync(lambda: plan_svc.extraer_planeacion(contenido, archivo))
    except Exception:
        _log.exception("no se pudo leer la planeación estratégica")
        raise HTTPException(status_code=502, detail="No pude leer el documento. Intenta de nuevo en un momento.")
    if not plan["es_planeacion"]:
        que_es = plan["que_es"] or "otro tipo de documento"
        raise HTTPException(status_code=422, detail=(
            f"Esto parece ser {que_es[:1].lower() + que_es[1:]}, no una planeación estratégica. "
            "Sube el documento de tu planeación, o sigue la entrevista sin él."))

    onb = await _onboarding(user_id, db)
    if onb is None:  # todavía no termina la entrevista: el documento necesita su expediente
        onb = OnboardingSession(user_id=user_id, completed_stages=[], memory_buffer={})
        db.add(onb)
        await db.flush()
    doc_id = uuid.uuid4()
    s3_key = generate_storage_key(onb.id, doc_id, archivo)
    await upload_to_storage(contenido, s3_key)
    db.add(Document(
        id=doc_id, session_id=onb.id, user_id=user_id, document_type=plan_svc.TIPO_DOCUMENTO,
        filename=archivo, s3_key=s3_key, processing_status="completed",
        agent_insights={plan_svc.CLAVE: plan},
    ))
    buf = dict(onb.memory_buffer or {})
    buf[plan_svc.CLAVE] = {**plan, "archivo": archivo, "document_id": str(doc_id),
                           "subido_at": datetime.now(timezone.utc).isoformat()}
    # Como cualquier documento del repositorio: los consejeros lo leen en sus sesiones.
    buf["documents"] = [*(buf.get("documents") or []), {
        "document_id": str(doc_id), "filename": archivo, "document_type": plan_svc.TIPO_DOCUMENTO,
        "file_size_kb": round(len(contenido) / 1024, 1), "status": "completed",
    }]
    onb.memory_buffer = buf
    flag_modified(onb, "memory_buffer")
    await db.commit()
    return {"archivo": archivo, "resumen": plan["resumen"], "objetivos": len(plan["objetivos"])}


@router.post("/onboarding/todd/close")
async def todd_close(
    user_id: str = Depends(get_current_user_id), db: AsyncSession = Depends(get_db),
):
    sess = await _current(user_id, db)
    if sess is None:
        return {"ok": False}
    sess.status = "done"

    onb = (await db.execute(
        select(OnboardingSession).where(OnboardingSession.user_id == user_id)
        .order_by(OnboardingSession.created_at.desc())
    )).scalars().first()
    if onb is None:
        onb = OnboardingSession(user_id=user_id, completed_stages=[], memory_buffer={})
        db.add(onb)

    # El expediente de Todd reemplaza los datos de la empresa, pero no lo que vive fuera de él:
    # la planeación estratégica que subió y la lista de documentos que leen los consejeros.
    previo = onb.memory_buffer or {}
    nuevo = state_to_memory_buffer(sess.state or {})
    for clave in (plan_svc.CLAVE, "documents"):
        if previo.get(clave):
            nuevo[clave] = previo[clave]
    onb.memory_buffer = nuevo
    onb.completed_stages = [1, 2, 3, 4, 5, 6, 7, 8]
    onb.completed_at = datetime.now(timezone.utc)
    flag_modified(onb, "memory_buffer")
    flag_modified(onb, "completed_stages")
    await db.commit()

    # Disparar el diagnóstico combinado (interno + web). Reemplaza el diagnóstico previo si lo hubiera.
    prev = (await db.execute(
        select(DiagnosticoEstrategico).where(DiagnosticoEstrategico.user_id == user_id)
        .order_by(DiagnosticoEstrategico.created_at.desc())
    )).scalars().first()
    if prev is not None:
        await db.delete(prev)
        await db.flush()
    diag = DiagnosticoEstrategico(user_id=user_id, status="generating")
    db.add(diag)
    await db.flush()
    await db.commit()
    try:
        from app.tasks.diagnostico_tasks import generate_diagnostico_task
        generate_diagnostico_task.delay(str(diag.id))
    except Exception:
        diag.status = "failed"
        diag.fail_reason = "no se pudo encolar"
        await db.commit()
    return {"ok": True}
