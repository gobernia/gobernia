"""Genera el ACTA de la sesión del Consejo Consultivo como PDF de 6 apartados con reportlab.

Determinista, sin DB ni IA. Recibe el dict de `OrdenCadenaOut` (usa `.model_dump()`)
y arma los apartados: Datos de la sesión, Orden del día, Análisis por punto, Acuerdos
sugeridos (con la decisión del dueño), Acuerdos adoptados y Resumen estratégico. Abre con
el «Alcance del análisis» y cierra con la «Nota de transparencia sobre el uso de IA»; cada
página lleva encabezado y pie de documento confidencial. Estilo del PDF del Roadmap.

`sesion` (solo el acta de una sesión): {consejeros, acuerdos, revision_puntos, documentos,
conclusion, avance_roadmap, riesgos}. Los acuerdos son los de `governance.acuerdos.acuerdo_dict`,
leídos al momento (no se congelan con el acta). Sin `sesion` (el acta del plan), los acuerdos
adoptados salen de la cadena, por punto.
"""
from io import BytesIO
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import cm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from app.services.pdf.logo import logo_flowable

# Paleta del PDF del Roadmap.
_NAVY = colors.HexColor("#1e3a5f")
_INK = colors.HexColor("#1f2937")
_MUTED = colors.HexColor("#64748b")
_SOFT = colors.HexColor("#f1f5f9")
_ZEBRA = colors.HexColor("#f8fafc")
_BORDER = colors.HexColor("#e2e8f0")
_WHITE = colors.white
_VERDE, _AMBAR, _ROJO, _GRIS = "#0f766e", "#b45309", "#b91c1c", "#64748b"

_PW, _PH = letter
_M = 2 * cm
_FW = _PW - 2 * _M  # ancho útil

_CERRADOS = {"completado", "cerrado"}
_MESES = ("ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic")
_MESES_LARGOS = ("enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
                 "septiembre", "octubre", "noviembre", "diciembre")
_CONSEJERO = {"CFO": "Finanzas", "CSO": "Estrategia", "CRO": "Riesgos", "Auditor": "Auditoría",
              "Retador": "Independiente"}
_ESTADO_ACUERDO = {"abierto": "Abierto", "en_progreso": "En progreso",
                   "completado": "Completado", "cerrado": "Cerrado"}
_ESTADO_PUNTO = {"cumplido": ("Cumplido", _VERDE), "parcial": ("Parcial", _AMBAR),
                 "no_cumplido": ("No cumplido", _ROJO), "sin_evidencia": ("Sin evidencia", _GRIS)}
_RIESGO = {"rojo": ("Crítico", _ROJO), "ambar": ("Atención", _AMBAR), "verde": ("Bajo control", _VERDE)}
# Decisión del dueño: texto y color. Sin símbolos: ✔/✘ no vienen en las fuentes base del PDF y
# los visores sin ZapfDingbats (Vista previa de Mac) los pintan como cuadros.
_DECISION = {
    "aceptado": ("Aceptado", _VERDE),
    "descartado": ("Descartado", _ROJO),
    "pendiente": ("Pendiente de decisión", _AMBAR),
}

_ALCANCE_SESION = (
    "Este documento integra el análisis que el Consejo Consultivo de inteligencia artificial hizo "
    "de la información de la empresa, su Roadmap y plan anual, el avance de las tareas y los "
    "documentos y evidencias cargados en Gobernia. Su finalidad es contrastar la información "
    "disponible, identificar desviaciones y oportunidades de mejora y proponer acuerdos para que el "
    "dueño los valore. Las propuestas requieren revisión y validación: solo los acuerdos que el dueño "
    "acepta se vuelven acuerdos adoptados, y este documento los distingue expresamente de las "
    "sugerencias."
)
_ALCANCE_PLAN = (
    "Este documento integra el seguimiento del plan anual: lo que se esperaba de cada prioridad, lo "
    "que ocurrió y la evidencia cargada en Gobernia. Los acuerdos que sugiere el Consejo Consultivo, "
    "con la decisión del dueño, aparecen en el acta de cada sesión."
)
_TRANSPARENCIA = (
    "Este documento se elaboró con apoyo de inteligencia artificial a partir de la información y los "
    "documentos que la empresa cargó en Gobernia. Los análisis, interpretaciones y recomendaciones "
    "están sujetos a revisión, validación y, en su caso, corrección por las personas facultadas. La "
    "herramienta no sustituye el criterio profesional ni la deliberación de los órganos de la "
    "empresa. Ninguna recomendación generada por inteligencia artificial constituye, por sí sola, un "
    "acuerdo formal: la facultad de aprobar, modificar, rechazar o implementar las decisiones "
    "corresponde al dueño o a las personas competentes. El documento adquiere carácter definitivo "
    "una vez revisado y aprobado conforme a los procedimientos aplicables."
)
_CONFIDENCIAL = ("Documento confidencial – de uso exclusivo del Consejo y de las personas "
                 "expresamente autorizadas.")


# ── Helpers de datos ─────────────────────────────────────────────────────────

def _s(value) -> str:
    return "" if value is None else str(value).strip()


def _clip(value, limite: int) -> str:
    """Trunca en frontera de palabra: una fila de tabla no puede pasar de una página."""
    texto = _s(value)
    if len(texto) <= limite:
        return texto
    corte = texto[:limite].rsplit(" ", 1)[0].rstrip(" ,;:.")
    return f"{corte or texto[:limite]}…"


def _fecha(iso) -> str:
    """'2026-12-15' -> '15 dic 2026'. Lo que no sea fecha se deja como viene."""
    t = _s(iso)
    try:
        a, m, d = t[:10].split("-")
        return f"{int(d)} {_MESES[int(m) - 1]} {a}"
    except (ValueError, IndexError):
        return t


def _fecha_larga(iso) -> str:
    """'2026-11-24' -> '24 de noviembre de 2026'."""
    t = _s(iso)
    try:
        a, m, d = t[:10].split("-")
        return f"{int(d)} de {_MESES_LARGOS[int(m) - 1]} de {a}"
    except (ValueError, IndexError):
        return t


def _estatus_punto(decision: str) -> tuple[str, str] | None:
    d = _s(decision)
    if not d:
        return None
    if d.startswith("Mantener"):
        return "Avanza según lo previsto", _VERDE
    if d.startswith("Corregir"):
        return "Con retraso", _ROJO
    return "Requiere revisión", _AMBAR


# ── Estilos y bloques ────────────────────────────────────────────────────────

def _estilos() -> dict:
    base = getSampleStyleSheet()["Normal"]

    def st(nombre, **kw):
        return ParagraphStyle(nombre, parent=base, fontName=kw.pop("font", "Helvetica"), **kw)

    return {
        "empresa": st("empresa", font="Helvetica-Bold", fontSize=11, leading=14, textColor=_NAVY),
        "titulo": st("titulo", font="Helvetica-Bold", fontSize=19, leading=23, textColor=_INK,
                     spaceBefore=2, spaceAfter=4),
        "meta": st("meta", fontSize=9.5, leading=13, textColor=_MUTED),
        "seccion": st("seccion", font="Helvetica-Bold", fontSize=12.5, leading=15, textColor=_NAVY),
        "sub": st("sub", font="Helvetica-Bold", fontSize=10, leading=13, textColor=_INK,
                  spaceBefore=10, spaceAfter=5, keepWithNext=1),
        "cuerpo": st("cuerpo", fontSize=9.5, leading=13.5, textColor=_INK, spaceAfter=4),
        "celda": st("celda", fontSize=8.5, leading=11.5, textColor=_INK),
        "celda_b": st("celda_b", font="Helvetica-Bold", fontSize=8.5, leading=11.5, textColor=_INK),
        "th": st("th", font="Helvetica-Bold", fontSize=8, leading=10.5, textColor=_WHITE),
        "etiqueta": st("etiqueta", font="Helvetica-Bold", fontSize=7.5, leading=10, textColor=_MUTED),
        "dato": st("dato", font="Helvetica-Bold", fontSize=12, leading=15, textColor=_NAVY),
        "muted": st("muted", fontSize=8.5, leading=11.5, textColor=_MUTED, spaceAfter=3),
        "banda": st("banda", font="Helvetica-Bold", fontSize=10.5, leading=13.5, textColor=_WHITE),
        "nota": st("nota", fontSize=7.5, leading=10.5, textColor=_MUTED, alignment=4),
    }


def _p(texto, estilo) -> Paragraph:
    return Paragraph(escape(_s(texto)), estilo)


def _color(texto: str, color: str, estilo) -> Paragraph:
    return Paragraph(f'<font color="{color}"><b>{escape(texto)}</b></font>', estilo)


def _seccion(titulo: str, st: dict) -> Table:
    """Título de apartado con una regla azul debajo; nunca queda solo al pie de una página."""
    t = Table([[Paragraph(escape(titulo), st["seccion"])]], colWidths=[_FW], spaceAfter=7)
    t.setStyle(TableStyle([
        ("LINEBELOW", (0, 0), (-1, -1), 1.2, _NAVY),
        ("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
        ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    t.keepWithNext = True
    return t


def _banda(texto: str, st: dict) -> Table:
    """Barra azul con el título del punto (como las franjas del Roadmap)."""
    t = Table([[Paragraph(escape(texto), st["banda"])]], colWidths=[_FW], spaceAfter=5)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), _NAVY),
        ("LEFTPADDING", (0, 0), (-1, -1), 10), ("RIGHTPADDING", (0, 0), (-1, -1), 10),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
    ]))
    t.keepWithNext = True
    return t


def _destacado(contenido, color=_NAVY) -> Table:
    """Caja gris suave con acento de color a la izquierda."""
    t = Table([["", contenido]], colWidths=[4, _FW - 4])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, 0), color), ("BACKGROUND", (1, 0), (1, 0), _SOFT),
        ("LEFTPADDING", (0, 0), (0, 0), 0), ("RIGHTPADDING", (0, 0), (0, 0), 0),
        ("LEFTPADDING", (1, 0), (1, 0), 11), ("RIGHTPADDING", (1, 0), (1, 0), 11),
        ("TOPPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
    ]))
    return t


def _tabla(encabezados: list[str], filas: list[list], anchos_cm: list[float], st: dict,
           extra: list | None = None) -> Table:
    """Tabla con encabezado azul (se repite al cambiar de página) y filas alternadas."""
    datos = [[Paragraph(escape(h), st["th"]) for h in encabezados], *filas]
    t = Table(datos, colWidths=[a * cm for a in anchos_cm], repeatRows=1)
    estilo = [
        ("BACKGROUND", (0, 0), (-1, 0), _NAVY),
        ("BOX", (0, 0), (-1, -1), 0.5, _BORDER),
        ("LINEBELOW", (0, 1), (-1, -1), 0.5, _BORDER),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 7), ("RIGHTPADDING", (0, 0), (-1, -1), 7),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]
    estilo += [("BACKGROUND", (0, i), (-1, i), _ZEBRA) for i in range(2, len(datos), 2)]
    t.setStyle(TableStyle(estilo + (extra or [])))
    return t


def _ficha(filas: list[tuple[str, object]], st: dict, ancho_etiqueta_cm: float = 3.6) -> Table:
    """Tabla de dos columnas: etiqueta (fondo gris) y su valor."""
    datos = [[Paragraph(escape(k), st["celda_b"]),
              v if not isinstance(v, str) else _p(v, st["celda"])] for k, v in filas]
    t = Table(datos, colWidths=[ancho_etiqueta_cm * cm, _FW - ancho_etiqueta_cm * cm])
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (0, -1), _SOFT),
        ("BOX", (0, 0), (-1, -1), 0.5, _BORDER),
        ("LINEBELOW", (0, 0), (-1, -1), 0.5, _BORDER),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]))
    return t


def _etiquetas(textos: list[str]) -> Table:
    """Fila de etiquetas (una por consejero), cada una a su medida."""
    t = Table([textos], hAlign="LEFT")
    t.setStyle(TableStyle([
        ("FONT", (0, 0), (-1, -1), "Helvetica-Bold", 8),
        ("TEXTCOLOR", (0, 0), (-1, -1), _NAVY),
        ("BACKGROUND", (0, 0), (-1, -1), _WHITE),
        ("GRID", (0, 0), (-1, -1), 0.5, _BORDER),
        ("LEFTPADDING", (0, 0), (-1, -1), 6), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]))
    return t


def _cifras(celdas: list[tuple[str, str]], st: dict) -> Table:
    """Fila de recuadros con una etiqueta chica y su dato (sin números gigantes)."""
    ancho = _FW / len(celdas)
    t = Table([[[Paragraph(escape(k.upper()), st["etiqueta"]), _p(v, st["dato"])]
                for k, v in celdas]], colWidths=[ancho] * len(celdas))
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), _SOFT),
        ("GRID", (0, 0), (-1, -1), 2, _WHITE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 7), ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
    ]))
    return t


def _parrafos(texto, estilo) -> list[Paragraph]:
    return [_p(b, estilo) for b in _s(texto).split("\n") if b.strip()]


def _marco(canv, doc, empresa: str, periodo: str) -> None:
    """Encabezado y pie en cada página."""
    canv.saveState()
    canv.setFont("Helvetica", 7.5)
    canv.setFillColor(_MUTED)
    canv.setStrokeColor(_BORDER)
    canv.setLineWidth(0.5)
    y_enc = _PH - _M + 0.55 * cm
    canv.drawString(_M, y_enc, _clip(f"Sesión de Consejo Consultivo · {empresa}", 90))
    canv.drawRightString(_PW - _M, y_enc, periodo)
    canv.line(_M, y_enc - 0.2 * cm, _PW - _M, y_enc - 0.2 * cm)
    y_pie = _M - 0.85 * cm
    canv.line(_M, y_pie + 0.4 * cm, _PW - _M, y_pie + 0.4 * cm)
    canv.drawString(_M, y_pie, _CONFIDENCIAL)
    canv.drawRightString(_PW - _M, y_pie, f"Página {canv.getPageNumber()}")
    canv.restoreState()


# ── El acta ──────────────────────────────────────────────────────────────────

def build_acta_pdf(cadena: dict, company_name: str | None, periodo_label: str,
                   fecha_iso: str, logo: bytes | None = None, sesion: dict | None = None) -> bytes:
    st = _estilos()
    empresa = _s(company_name) or "Sin nombre"
    buf = BytesIO()
    doc = SimpleDocTemplate(
        buf, pagesize=letter, topMargin=_M, bottomMargin=_M, leftMargin=_M, rightMargin=_M,
        title=f"Acta de la Sesión de Consejo Consultivo — {empresa} — {periodo_label}",
        author="Gobernia",
    )
    puntos = cadena.get("puntos") or []
    anio = cadena.get("anio")
    ses = sesion or {}
    sugeridos = list(ses.get("acuerdos") or [])
    story: list = []

    # ── Portada: logo, empresa, título y alcance ─────────────────────────────
    # escape() en TODO el contenido de usuario: reportlab parsea markup XML.
    marca = logo_flowable(logo, height_cm=1.2)
    if marca is not None:
        story += [marca, Spacer(1, 0.35 * cm)]
    story.append(_p(empresa, st["empresa"]))
    story.append(Paragraph("Acta de la Sesión de Consejo Consultivo", st["titulo"]))
    story.append(_p(f"{periodo_label} · {_fecha_larga(fecha_iso)} · Documento sujeto a validación",
                    st["meta"]))
    story.append(Spacer(1, 0.45 * cm))
    story.append(_destacado([
        Paragraph("ALCANCE DEL ANÁLISIS", st["etiqueta"]), Spacer(1, 3),
        _p(_ALCANCE_SESION if sesion is not None else _ALCANCE_PLAN, st["celda"]),
    ]))
    story.append(Spacer(1, 0.5 * cm))

    # ── Apartado 1 · Datos de la sesión ──────────────────────────────────────
    story += [_seccion("1. Datos de la sesión", st)]
    datos: list[tuple[str, object]] = [
        ("Empresa", empresa),
        ("Sesión", f"Consejo Consultivo · {periodo_label} · Ordinaria"),
        ("Fecha", _fecha_larga(fecha_iso)),
    ]
    consejeros = [_CONSEJERO.get(_s(c), _s(c)) for c in (ses.get("consejeros") or []) if _s(c)]
    if consejeros:
        datos.append(("Consejeros que participaron", _etiquetas(consejeros)))
    if sesion is not None:
        docs = [_s(d) for d in (ses.get("documentos") or []) if _s(d)]
        datos.append(("Documentos de la sesión",
                      _clip(", ".join(docs), 900) if docs else "No se subieron documentos para esta sesión."))
    story.append(_ficha(datos, st))

    # ── Apartado 2 · Orden del día ───────────────────────────────────────────
    story += [Spacer(1, 0.5 * cm), _seccion("2. Orden del día", st)]
    if puntos:
        filas = []
        for i, p in enumerate(puntos, start=1):
            nombre = _s(p.get("nombre")) or f"Prioridad {i}"
            celda = [_p(nombre, st["celda_b"])]
            if _s(p.get("objetivo")):
                celda.append(_p(_clip(p.get("objetivo"), 300), st["muted"]))
            filas.append([_p(f"{i}.", st["celda_b"]), celda])
        t = Table(filas, colWidths=[0.9 * cm, _FW - 0.9 * cm])
        t.setStyle(TableStyle([
            ("LINEBELOW", (0, 0), (-1, -1), 0.5, _BORDER),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TEXTCOLOR", (0, 0), (0, -1), _NAVY),
            ("LEFTPADDING", (0, 0), (-1, -1), 4), ("RIGHTPADDING", (0, 0), (-1, -1), 4),
            ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ]))
        story.append(t)
    else:
        story.append(Paragraph("Sin puntos en la orden del día.", st["muted"]))

    # ── Apartado 3 · Análisis por punto ──────────────────────────────────────
    story += [Spacer(1, 0.5 * cm), _seccion("3. Análisis por punto", st)]
    if not puntos:
        story.append(Paragraph("Sin puntos que analizar.", st["muted"]))
    for i, p in enumerate(puntos, start=1):
        nombre = _s(p.get("nombre")) or f"Prioridad {i}"
        a = p.get("analisis") or {}
        esperaba = a.get("que_se_esperaba") or {}
        ocurrio = a.get("que_ocurrio") or {}
        evidencia = a.get("evidencia") or {}
        desviacion = a.get("desviacion") or {}
        kpis = [k for k in (ocurrio.get("kpis") or p.get("kpis") or []) if _s((k or {}).get("label"))]

        if i > 1:
            story.append(Spacer(1, 0.35 * cm))
        story.append(_banda(f"Punto {i} · {nombre}", st))
        estatus = _estatus_punto(a.get("decision_sugerida"))
        if estatus:
            story.append(Paragraph(f'<b>Estatus:</b> <font color="{estatus[1]}"><b>{escape(estatus[0])}</b></font>',
                                   st["cuerpo"]))

        esperado = f"{esperaba.get('tareas_planeadas') or 0} tareas planeadas"
        if not kpis and _s(esperaba.get("meta")):
            esperado = f"{_s(esperaba.get('meta'))} · {esperado}"
        story.append(_cifras_texto([
            ("Qué se esperaba", esperado),
            ("Qué ocurrió", f"{ocurrio.get('hechas') or 0} hechas · {ocurrio.get('en_proceso') or 0} en "
                            f"proceso · {ocurrio.get('pendientes') or 0} pendientes"),
            ("Evidencia", f"{evidencia.get('documentos_subidos') or 0} documentos subidos"),
            ("Desviación", f"{desviacion.get('tareas_vencidas') or 0} tareas vencidas · "
                           f"{desviacion.get('kpis_sin_dato') or 0} indicadores sin dato"),
        ], st))

        if kpis:
            story.append(Spacer(1, 6))
            story.append(_tabla(
                ["Indicador", "Actual", "Meta"],
                [[_p(_clip(k.get("label"), 160), st["celda"]),
                  _p(_clip(k.get("actual"), 80) or "sin dato", st["celda"]),
                  _p(_clip(k.get("meta"), 80) or "por definir", st["celda_b"])] for k in kpis],
                [9.4, 4.0, 4.2], st))

        story.append(Spacer(1, 6))
        explicacion = _s(a.get("explicacion")) or "Se documenta durante la sesión."
        story.append(Paragraph(f"<b>Explicación de la administración:</b> {escape(explicacion)}", st["cuerpo"]))
        decision = _s(a.get("decision_sugerida")) or "Por definir."
        story.append(_destacado(Paragraph(f"<b>Qué decide el Consejo:</b> {escape(decision)}", st["celda"])))
        fuente = f"Fuente: plan anual{f' {anio}' if anio else ''}, tablero de tareas y evidencias cargadas en Gobernia."
        solicitados = [_s(d.get("doc")) for d in (p.get("documentos_solicitados") or []) if _s(d.get("doc"))]
        if solicitados:
            fuente += f" Documentos que sustentan el punto: {_clip(', '.join(solicitados), 500)}."
        story.append(Spacer(1, 4))
        story.append(_p(fuente, st["muted"]))

    revision = [r for r in (ses.get("revision_puntos") or []) if _s(r.get("punto"))]
    if revision:
        story.append(Paragraph("Revisión del Consejo · tareas del periodo", st["sub"]))
        filas = []
        for r in revision:
            texto, color = _ESTADO_PUNTO.get(_s(r.get("estado")), _ESTADO_PUNTO["sin_evidencia"])
            lectura = _clip(r.get("lectura"), 700)
            if _s(r.get("decision")):
                lectura = f"{lectura} El Consejo: {_clip(r.get('decision'), 400)}".strip()
            filas.append([_p(_clip(r["punto"], 200), st["celda_b"]), _color(texto, color, st["celda"]),
                          _p(lectura, st["celda"])])
        story.append(_tabla(["Tarea", "Estado", "Lo que vio el Consejo"], filas, [5.0, 2.4, 10.2], st))

    if _s(ses.get("conclusion")):
        story.append(Paragraph("Conclusión del Consejo", st["sub"]))
        story += _parrafos(ses.get("conclusion"), st["cuerpo"])
    if _s(ses.get("avance_roadmap")):
        story.append(Paragraph("Avance contra el Roadmap", st["sub"]))
        story += _parrafos(ses.get("avance_roadmap"), st["cuerpo"])
    riesgos = [r for r in (ses.get("riesgos") or []) if _s((r or {}).get("texto"))]
    if riesgos:
        story.append(Paragraph("Riesgos que el Consejo pone sobre la mesa", st["sub"]))
        filas, extra = [], []
        for n, r in enumerate(riesgos, start=1):
            texto, color = _RIESGO.get(_s(r.get("nivel")), _RIESGO["ambar"])
            filas.append(["", _color(texto, color, st["celda"]), _p(_clip(r.get("texto"), 700), st["celda"]),
                          _p(_clip(r.get("fuente"), 200) or "—", st["muted"])])
            extra.append(("BACKGROUND", (0, n), (0, n), colors.HexColor(color)))
        story.append(_tabla(["", "Nivel", "Riesgo", "Fuente"], filas, [0.25, 2.3, 10.3, 4.75], st,
                            extra=[("LEFTPADDING", (0, 0), (0, -1), 0), ("RIGHTPADDING", (0, 0), (0, -1), 0),
                                   *extra]))

    # ── Apartado 4 · Acuerdos sugeridos (y lo que decidió el dueño) ──────────
    story += [Spacer(1, 0.5 * cm), _seccion("4. Acuerdos sugeridos por el Consejo", st)]
    if sesion is None:
        story.append(Paragraph(
            "El Consejo sugiere acuerdos cuando sesiona el periodo; aparecen en el acta de esa sesión.",
            st["muted"]))
    elif not sugeridos:
        story.append(Paragraph("El Consejo no dejó acuerdos sugeridos en esta sesión.", st["muted"]))
    else:
        story.append(Paragraph(
            "Propuestas del Consejo para que el dueño las valore. Solo las aceptadas son acuerdos adoptados.",
            st["muted"]))
        story.append(Spacer(1, 4))
    for n, ac in enumerate(sugeridos, start=1):
        story.append(_tarjeta_sugerencia(n, ac, st))
        story.append(Spacer(1, 8))

    # ── Apartado 5 · Acuerdos adoptados ──────────────────────────────────────
    story += [Spacer(1, 0.3 * cm), _seccion("5. Acuerdos adoptados", st)]
    filas = []
    if sesion is not None:
        for n, ac in enumerate(sugeridos, start=1):
            if ac.get("decision") != "aceptado":
                continue
            filas.append(_fila_adoptado(str(n), _s(ac.get("texto")), ac.get("responsable_nombre"),
                                        ac.get("fecha_compromiso"), ac.get("status"), st))
        encabezado_id = "Sug."
        vacio = "Aún no hay acuerdos adoptados: el dueño no ha aceptado ninguna sugerencia."
    else:
        for i, p in enumerate(puntos, start=1):
            for ac in (p.get("acuerdos") or []):
                filas.append(_fila_adoptado(str(i), _s(ac.get("descripcion")), ac.get("responsable"),
                                            ac.get("fecha_compromiso"), ac.get("status"), st))
        encabezado_id = "Punto"
        vacio = "Sin acuerdos registrados aún."
    if filas:
        story.append(_tabla([encabezado_id, "Acuerdo", "Responsable", "Fecha", "Estado"], filas,
                            [1.3, 8.1, 3.4, 2.4, 2.4], st))
    else:
        story.append(Paragraph(vacio, st["muted"]))

    # ── Apartado 6 · Resumen estratégico (determinista, sin IA) ──────────────
    story += [Spacer(1, 0.5 * cm), _seccion("6. Resumen estratégico", st)]
    total = len(puntos)
    avanzan = sum(1 for p in puntos
                  if _s((p.get("analisis") or {}).get("decision_sugerida")).startswith("Mantener"))
    con_desviacion = total - avanzan
    if sesion is not None:  # los de esta sesión, igual que el apartado 5
        acuerdos_abiertos = sum(1 for ac in sugeridos
                                if ac.get("decision") == "aceptado" and _s(ac.get("status")).lower() not in _CERRADOS)
    else:
        acuerdos_abiertos = sum(1 for p in puntos for ac in (p.get("acuerdos") or [])
                                if _s(ac.get("status")).lower() not in _CERRADOS)
    docs_solicitados = sum(len(p.get("documentos_solicitados") or []) for p in puntos)
    story.append(_cifras([
        ("Prioridades", str(total)), ("Avanzan", str(avanzan)), ("Requieren atención", str(con_desviacion)),
        ("Acuerdos abiertos", str(acuerdos_abiertos)), ("Documentos solicitados", str(docs_solicitados)),
    ], st))
    story.append(Spacer(1, 7))
    resumen = (
        f"En seguimiento {total} prioridades: {avanzan} avanzan según lo previsto, "
        f"{con_desviacion} requieren atención por desviación. "
        f"{acuerdos_abiertos} acuerdos abiertos. "
        f"{docs_solicitados} documentos solicitados para esta sesión."
    )
    cuenta = {d: sum(1 for ac in sugeridos if ac.get("decision") == d)
              for d in ("aceptado", "descartado", "pendiente")}
    if sugeridos:
        resumen += (
            f" El Consejo sugirió {len(sugeridos)} acuerdos: {cuenta['aceptado']} aceptados, "
            f"{cuenta['descartado']} descartados y {cuenta['pendiente']} pendientes de decisión."
        )
    story.append(_p(resumen, st["cuerpo"]))

    pendientes = [(n, ac) for n, ac in enumerate(sugeridos, start=1) if ac.get("decision") == "pendiente"]
    if pendientes:
        story.append(Paragraph("Sugerencias pendientes de decisión", st["sub"]))
        story.append(Paragraph(
            "Se someten a consideración del dueño y no constituyen acuerdos adoptados. Se sugiere "
            "decidirlas antes de la próxima sesión.", st["muted"]))
        story.append(Spacer(1, 4))
        story.append(_tabla(
            ["Sug.", "Propuesta", "Responsable sugerido", "Fecha sugerida"],
            [[_p(str(n), st["celda_b"]),
              _p(_clip(ac.get("texto_sugerido") or ac.get("texto"), 600), st["celda"]),
              _p(_s(ac.get("responsable_sugerido")) or "por definir", st["celda"]),
              _p(_fecha(ac.get("fecha_sugerida") or ac.get("fecha_compromiso")) or "por definir", st["celda"])]
             for n, ac in pendientes],
            [1.3, 9.5, 3.9, 2.9], st))

    # ── Nota de transparencia y pie ──────────────────────────────────────────
    story.append(Spacer(1, 0.7 * cm))
    story.append(Paragraph("NOTA DE TRANSPARENCIA SOBRE EL USO DE INTELIGENCIA ARTIFICIAL", st["etiqueta"]))
    story.append(Spacer(1, 3))
    story.append(Paragraph(escape(_TRANSPARENCIA), st["nota"]))
    story.append(Spacer(1, 10))
    story.append(_p(f"Generado por Gobernia — {_fecha_larga(fecha_iso)}", st["muted"]))

    marco = lambda c, d: _marco(c, d, empresa, periodo_label)  # noqa: E731
    doc.build(story, onFirstPage=marco, onLaterPages=marco)
    return buf.getvalue()


def _cifras_texto(celdas: list[tuple[str, str]], st: dict) -> Table:
    """Como `_cifras` pero con texto corrido en vez de un número (análisis del punto)."""
    ancho = _FW / len(celdas)
    t = Table([[[Paragraph(escape(k.upper()), st["etiqueta"]), _p(v, st["celda"])] for k, v in celdas]],
              colWidths=[ancho] * len(celdas))
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), _SOFT),
        ("GRID", (0, 0), (-1, -1), 2, _WHITE),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 8), ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
    ]))
    return t


def _tarjeta_sugerencia(n: int, ac: dict, st: dict) -> Table:
    """Una sugerencia del Consejo: qué propone, su explicación y lo que decidió el dueño."""
    prioridad = _s(ac.get("prioridad")) or "media"
    pilar = _s(ac.get("pilar")) or "Transversal"
    resp = _s(ac.get("responsable_sugerido")) or "por definir"
    fecha_sug = _fecha(ac.get("fecha_sugerida") or ac.get("fecha_compromiso")) or "por definir"
    texto, color = _DECISION.get(_s(ac.get("decision")), _DECISION["pendiente"])
    sug = ac.get("sugerencia") or {}

    filas = [
        [_p(f"Sugerencia {n} · Prioridad {prioridad} · Pilar: {pilar}", st["etiqueta"]), ""],
        [_p(_clip(ac.get("texto_sugerido") or ac.get("texto"), 600), st["celda_b"]), ""],
        [_p(f"Responsable sugerido: {resp} · Fecha sugerida: {fecha_sug}", st["muted"]), ""],
    ]
    for etiqueta, clave in (("Qué se identificó", "situacion"), ("Por qué se sugiere", "por_que"),
                            ("Qué busca mejorar", "busca")):
        if _s(sug.get(clave)):
            filas.append([_p(etiqueta, st["celda_b"]), _p(_clip(sug.get(clave), 900), st["celda"])])
    filas.append([_p("Decisión del dueño", st["celda_b"]), _color(texto, color, st["celda"])])

    t = Table(filas, colWidths=[3.4 * cm, _FW - 3.4 * cm])
    t.setStyle(TableStyle([
        ("SPAN", (0, 0), (1, 0)), ("SPAN", (0, 1), (1, 1)), ("SPAN", (0, 2), (1, 2)),
        ("BACKGROUND", (0, 0), (-1, 2), _SOFT),
        ("LINEBELOW", (0, 2), (-1, -1), 0.5, _BORDER),
        ("LINEBEFORE", (0, 0), (0, -1), 3, colors.HexColor(color)),
        ("BOX", (0, 0), (-1, -1), 0.5, _BORDER),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, 0), 7), ("BOTTOMPADDING", (0, 2), (-1, 2), 7),
    ]))
    return t


def _fila_adoptado(ident: str, texto: str, responsable, fecha, status, st: dict) -> list:
    estado = _s(status) or "abierto"
    return [
        _p(ident, st["celda_b"]),
        _p(_clip(texto, 600), st["celda"]),
        _p(_s(responsable) or "Sin responsable", st["celda"]),
        _p(_fecha(fecha) or "Sin fecha", st["celda"]),
        _p(_ESTADO_ACUERDO.get(estado, estado), st["celda"]),
    ]
