"use client"

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { useRouter } from "next/navigation"
import Link from "next/link"
import {
  Loader2, ChevronDown, Check, ArrowRight, Gavel, CornerDownRight, UserPlus, X,
  Upload, Paperclip, Download, Trash2, ShieldCheck, AlertTriangle, Clock, Info, Link2,
  CircleDashed, MessageSquare, Ellipsis, LogOut,
} from "lucide-react"
import {
  BoardMes, BoardTask, Periodicidad, TaskStatus, Validacion, ValidacionEstado,
  getBoardFull, setTaskEstado, setTaskOwner, setTaskIncluida, eliminarTarea, abrirSesionMes,
  getQueSubir, type QueSubir,
} from "@/lib/board"
import {
  Evidence, getEvidence, uploadEvidence, deleteEvidence, downloadEvidenceUrl,
} from "@/lib/evidence"
import { getColaboradorLink } from "@/lib/colaborador"
import { abrirTodd, avisarTodd, nuevoMensajeDeTodd, textoDelAviso } from "@/lib/toddEventos"

/**
 * El tablero tipo Monday del plan mensual, en el sistema de diseño Bento.
 *
 * Estructura de Monday con colores Bento: rejilla real (líneas verticales y
 * horizontales), columnas con sombreado alterno para que cada una "se note", la celda
 * de Estado rellena del color del estado (editable, optimista) y la de Responsable
 * editable con popover (input prellenado + chips de responsables ya usados).
 */

// ── Bento design system color tokens ──
const INK = "#0E1626"      // primary text
const MUTED = "#6E7686"    // tertiary text
const CARD = "#FFFFFF"     // cards/containers
const SAND = "#E8E3D8"     // accent backgrounds
const BNAVY = "#152742"    // navy accent
const LINE = "#E2E2DC"     // borders

// ── Estado: etiqueta + color sobrio (hex literal; Tailwind v4 no ve clases dinámicas) ──
const ESTADOS: TaskStatus[] = ["pendiente", "en_progreso", "completada"]

const ESTADO_LABEL: Record<TaskStatus, string> = {
  pendiente:   "Aún sin ejecutar",
  en_progreso: "En proceso",
  completada:  "Hecho",
}

const ESTADO_COLOR: Record<TaskStatus, string> = {
  pendiente:   MUTED,     // bento MUTED
  en_progreso: "#0f766e", // verde: lo que avanza
  completada:  "#0f766e", // verde
}

// ── Filete de color por grupo de mes: paleta rotatoria Bento (navy y variantes) ──
// Array literal de hex — NADA dinámico por el JIT de Tailwind.
const FILETE = [BNAVY, "#1f3a52", "#203950", "#2d4563", "#1a334d", "#26384a"]

const filete = (i: number) => FILETE[i % FILETE.length]

// ── Rejilla de columnas: mismo template en encabezado y filas ──
// Tablero ancho tipo Monday: la 1ª (Tarea) queda congelada y respira; las demás
// tienen ancho fijo y se desplazan en horizontal dentro del contenedor de la tabla.
const GRID_COLS = "md:grid-cols-[minmax(260px,1fr)_220px_200px_120px_120px_260px]"
// Ancho mínimo de la rejilla: fuerza el scroll horizontal cuando el tablero aprieta.
const GRID_MINW = "md:min-w-[1180px]"

// La columna Tarea queda fija a la izquierda (sticky) con fondo sólido y un corte
// (borde + sombra) para marcar el congelado mientras el resto se desplaza. Solo en
// desktop; en móvil el layout de bloque no necesita congelar nada.
const STICKY_TAREA = `md:sticky md:left-0 md:z-[15] md:shadow-[6px_0_10px_-8px_rgba(21,39,66,0.22)]`

// ── Fecha corta es-MX ("15 mar") ──
function venceCorto(iso: string | null): string {
  if (!iso) return ""
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleDateString("es-MX", { day: "numeric", month: "short" })
}

// ── Iniciales del responsable ──
function iniciales(nombre: string): string {
  const partes = nombre.trim().split(/\s+/).filter(Boolean)
  if (partes.length === 0) return "?"
  if (partes.length === 1) return partes[0].slice(0, 2).toUpperCase()
  return (partes[0][0] + partes[partes.length - 1][0]).toUpperCase()
}

// ── Prioridad: 3 barras discretas (alta 3 · media 2 · baja 1) ──
const PRIORIDAD_LLENAS: Record<BoardTask["priority"], number> = { alta: 3, media: 2, baja: 1 }
const PRIORIDAD_LABEL: Record<BoardTask["priority"], string> = {
  alta: "Prioridad alta", media: "Prioridad media", baja: "Prioridad baja",
}

function Prioridad({ nivel }: { nivel: BoardTask["priority"] }) {
  const llenas = PRIORIDAD_LLENAS[nivel]
  return (
    <span className="inline-flex items-end gap-0.5" role="img" aria-label={PRIORIDAD_LABEL[nivel]} title={PRIORIDAD_LABEL[nivel]}>
      {[0, 1, 2].map(i => (
        <span key={i} className="w-1 rounded-full"
          style={{ height: 7 + i * 4, backgroundColor: i < llenas ? BNAVY : LINE }} />
      ))}
    </span>
  )
}

// ── Menú flotante: escapa de cualquier contenedor con overflow ──
// Se posiciona con `position: fixed` a partir del getBoundingClientRect() del botón
// disparador, así NINGÚN overflow lo recorta (el bug de la última fila). Voltea hacia
// arriba si no hay espacio abajo, se clampea al borde derecho, y se cierra con clic
// fuera o con Escape; con scroll y resize se reposiciona para seguir al botón.
function MenuFlotante({ anchorRef, open, onClose, ancho, altoEstimado = 240, children }: {
  anchorRef: React.RefObject<HTMLButtonElement | null>
  open: boolean
  onClose: () => void
  ancho: number
  altoEstimado?: number
  children: React.ReactNode
}) {
  const [coords, setCoords] = useState<{ left: number; top: number | null; bottom: number | null }>(
    { left: 0, top: null, bottom: null },
  )

  useLayoutEffect(() => {
    if (!open) return
    const posicionar = () => {
      const btn = anchorRef.current
      if (!btn) return
      const rect = btn.getBoundingClientRect()
      // Voltea hacia arriba solo si no cabe abajo Y sí cabe arriba.
      const flipUp = rect.bottom + altoEstimado > window.innerHeight && rect.top > altoEstimado
      // Alinea a la izquierda del botón y clampea para no salirse por la derecha.
      let left = rect.left
      const maxLeft = window.innerWidth - ancho - 8
      if (left > maxLeft) left = maxLeft
      if (left < 8) left = 8
      setCoords(
        flipUp
          ? { left, top: null, bottom: window.innerHeight - rect.top + 4 }
          : { left, top: rect.bottom + 4, bottom: null },
      )
    }
    posicionar()
    // Con scroll o resize (teclado del celular, foco en un campo) el menú SIGUE al botón;
    // antes se cerraba y el dueño no alcanzaba a escribir el correo del responsable.
    // capture: true atrapa el scroll de contenedores internos (el mes con overflow-x).
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose() }
    window.addEventListener("scroll", posicionar, true)
    window.addEventListener("resize", posicionar)
    window.addEventListener("keydown", onKey)
    return () => {
      window.removeEventListener("scroll", posicionar, true)
      window.removeEventListener("resize", posicionar)
      window.removeEventListener("keydown", onKey)
    }
  }, [open, anchorRef, ancho, altoEstimado, onClose])

  if (!open) return null

  return createPortal(
    <>
      {/* Backdrop de cierre (debajo del menú) */}
      <button type="button" aria-hidden tabIndex={-1}
        className="fixed inset-0 z-[60] cursor-default" onClick={onClose} />
      {/* Menú (encima del backdrop) */}
      <div
        style={{
          position: "fixed",
          left: coords.left,
          top: coords.top ?? undefined,
          bottom: coords.bottom ?? undefined,
          width: ancho,
          zIndex: 61,
        }}>
        {children}
      </div>
    </>,
    document.body,
  )
}

// ── Celda de Responsable, editable con popover ──
function ResponsableCelda({ owner, ownerEmail, sugerencias, onChange }: {
  owner: string | null
  ownerEmail: string | null
  sugerencias: string[]
  onChange: (owner: string, email: string | null) => void
}) {
  const [open, setOpen] = useState(false)
  const [valor, setValor] = useState(owner ?? "")
  const [correo, setCorreo] = useState(ownerEmail ?? "")
  const [copiado, setCopiado] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)

  const copiarEnlace = async () => {
    const email = correo.trim()
    if (!email) return
    try {
      const { token } = await getColaboradorLink(email, valor.trim() || owner)
      const url = `${window.location.origin}/t/${token}`
      await navigator.clipboard.writeText(url)
      setCopiado(true)
      window.setTimeout(() => setCopiado(false), 2000)
    } catch {
      /* noop */
    }
  }

  const abrir = () => { setValor(owner ?? ""); setCorreo(ownerEmail ?? ""); setOpen(true) }
  const cerrar = () => setOpen(false)
  // Asigna si cambió el nombre O el correo. Con el correo prellenado a "" cuando no había.
  const confirmar = (v: string, email: string | null) => {
    const nuevo = v.trim()
    const nuevoEmail = email?.trim() || null
    setOpen(false)
    if (nuevo && (nuevo !== (owner ?? "") || nuevoEmail !== (ownerEmail ?? null))) {
      onChange(nuevo, nuevoEmail)
    }
  }

  // Chips de acceso rápido: responsables ya usados, sin el actual.
  const chips = sugerencias.filter(s => s !== owner)

  return (
    <div className="relative min-w-0 w-full">
      <button ref={btnRef} type="button" onClick={abrir}
        aria-haspopup="dialog" aria-expanded={open}
        aria-label={owner ? `Responsable: ${owner}. Cambiar responsable` : "Sin asignar. Asignar responsable"}
        className="group inline-flex items-center gap-2 min-w-0 max-w-full rounded-lg -mx-1.5 px-1.5 py-1 text-left transition-colors focus-visible:outline-none focus-visible:ring-2"
        style={{ outlineColor: BNAVY }}>
        {owner ? (
          <>
            <span className="h-6 w-6 rounded-full text-[10px] font-bold flex items-center justify-center shrink-0"
              style={{ backgroundColor: BNAVY, color: CARD }}>
              {iniciales(owner)}
            </span>
            <span className="text-xs truncate" style={{ color: INK }}>{owner}</span>
          </>
        ) : (
          <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: MUTED }}>
            <UserPlus className="h-3.5 w-3.5" />
            Sin asignar
          </span>
        )}
        {/* Flecha: deja claro que se despliega el menú del responsable */}
        <ChevronDown aria-hidden
          className={`h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
          style={{ color: MUTED }} />
      </button>

      <MenuFlotante anchorRef={btnRef} open={open} onClose={cerrar} ancho={256} altoEstimado={200}>
        <div role="dialog" aria-label="Editar responsable"
          className="w-full rounded-xl shadow-lg p-3 space-y-2.5"
          style={{ border: `1px solid ${LINE}`, backgroundColor: SAND }}>
          <input
              autoFocus
              value={valor}
              onChange={e => setValor(e.target.value)}
              onKeyDown={e => {
                if (e.key === "Enter") { e.preventDefault(); confirmar(valor, correo) }
                else if (e.key === "Escape") { e.preventDefault(); cerrar() }
              }}
              placeholder="Nombre del responsable"
              className="w-full rounded-lg px-2.5 py-2 text-sm placeholder:text-[color:inherit] focus-visible:outline-none focus-visible:ring-2"
              style={{ border: `1px solid ${LINE}`, backgroundColor: CARD, color: INK, outlineColor: BNAVY }}
            />

            <div className="space-y-1">
              <input
                type="email"
                value={correo}
                onChange={e => setCorreo(e.target.value)}
                onKeyDown={e => {
                  if (e.key === "Enter") { e.preventDefault(); confirmar(valor, correo) }
                  else if (e.key === "Escape") { e.preventDefault(); cerrar() }
                }}
                placeholder="Correo (opcional, para compartirle sus tareas)"
                className="w-full rounded-lg px-2.5 py-2 text-sm placeholder:text-[color:inherit] focus-visible:outline-none focus-visible:ring-2"
                style={{ border: `1px solid ${LINE}`, backgroundColor: CARD, color: INK, outlineColor: BNAVY }}
              />
              <p className="text-[10px] leading-snug" style={{ color: MUTED }}>
                Con su correo generamos un enlace a sus puntos para que se lo compartas. No necesita crear cuenta.
              </p>
              {correo.trim() && (
                <button type="button" onClick={copiarEnlace}
                  className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors"
                  style={{ border: `1px solid ${LINE}`, backgroundColor: CARD, color: BNAVY }}>
                  {copiado ? <Check className="h-3.5 w-3.5" /> : <Link2 className="h-3.5 w-3.5" />}
                  {copiado ? "¡Copiado!" : "Copiar enlace de sus tareas"}
                </button>
              )}
            </div>

            {chips.length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[10px] font-medium uppercase tracking-wider" style={{ color: MUTED }}>Del tablero</p>
                <div className="flex flex-wrap gap-1.5">
                  {chips.map(c => (
                    <button key={c} type="button" onClick={() => confirmar(c, ownerEmail)}
                      className="inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs transition-colors"
                      style={{ border: `1px solid ${LINE}`, backgroundColor: CARD, color: INK }}>
                      <span className="h-4 w-4 rounded-full text-[8px] font-bold flex items-center justify-center shrink-0"
                        style={{ backgroundColor: BNAVY, color: CARD }}>
                        {iniciales(c)}
                      </span>
                      <span className="truncate max-w-[8rem]">{c}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="flex items-center gap-2 pt-0.5">
              <button type="button" onClick={() => confirmar(valor, correo)}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
                style={{ backgroundColor: BNAVY, color: CARD }}>
                <Check className="h-3.5 w-3.5" />
                Asignar
              </button>
              <button type="button" onClick={cerrar}
                className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
                style={{ border: `1px solid ${LINE}`, color: MUTED }}>
                <X className="h-3.5 w-3.5" />
                Cancelar
              </button>
            </div>
        </div>
      </MenuFlotante>
    </div>
  )
}

// ── Celda de Estado tipo Monday: rellena del color del estado, editable (optimista) ──
function EstadoCelda({ status, onChange }: { status: TaskStatus; onChange: (s: TaskStatus) => void }) {
  const [open, setOpen] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)
  const color = ESTADO_COLOR[status]

  return (
    <div className="relative h-full">
      <button ref={btnRef} type="button" onClick={() => setOpen(o => !o)}
        aria-haspopup="listbox" aria-expanded={open}
        aria-label={`Estado: ${ESTADO_LABEL[status]}. Cambiar estado`}
        className="w-full h-full min-h-[2.75rem] flex items-center gap-2 px-4 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset"
        style={{ color, backgroundColor: `${color}22`, outlineColor: BNAVY }}>
        <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
        <span className="flex-1 text-left truncate">{ESTADO_LABEL[status]}</span>
        <ChevronDown className="h-3.5 w-3.5 opacity-60 shrink-0" />
      </button>

      <MenuFlotante anchorRef={btnRef} open={open} onClose={() => setOpen(false)} ancho={200} altoEstimado={140}>
        <ul role="listbox" aria-label="Estados"
          className="w-full rounded-xl shadow-lg py-1"
          style={{ border: `1px solid ${LINE}`, backgroundColor: SAND }}>
          {ESTADOS.map(s => (
            <li key={s} role="option" aria-selected={s === status}>
              <button type="button"
                onClick={() => { setOpen(false); if (s !== status) onChange(s) }}
                className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-left transition-colors"
                style={{ backgroundColor: "transparent" }}>
                <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: ESTADO_COLOR[s] }} />
                <span className="flex-1" style={{ color: ESTADO_COLOR[s] }}>{ESTADO_LABEL[s]}</span>
                {s === status && <Check className="h-3.5 w-3.5" style={{ color: MUTED }} />}
              </button>
            </li>
          ))}
        </ul>
      </MenuFlotante>
    </div>
  )
}

// ── Etiqueta de columna en móvil (bloque) ──
function EtiquetaMovil({ children }: { children: string }) {
  return (
    <span className="md:hidden text-[10px] font-medium uppercase tracking-wider w-20 shrink-0" style={{ color: MUTED }}>
      {children}
    </span>
  )
}

// ── Lee el mensaje de error legible del backend (err.response.data.detail) ──
function detalleError(err: unknown): string | undefined {
  return (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
}

// ── Badge de validación del Auditor ──
// El Auditor lee el documento en cuanto se sube (y de nuevo al sesionar el mes).
const VALIDACION: Record<ValidacionEstado, {
  color: string; label: string; Icon: typeof ShieldCheck
}> = {
  validada:     { color: "#0f766e", label: "Validado por el Auditor", Icon: ShieldCheck },
  parcial:      { color: "#1d4ed8", label: "Avance parcial",          Icon: CircleDashed },
  insuficiente: { color: "#5a6b82", label: "Falta sustento",          Icon: AlertTriangle },
  sin_revisar:  { color: MUTED,    label: "Sin revisar",             Icon: Clock },
  revisando:    { color: BNAVY,    label: "La IA lo está leyendo…",  Icon: Loader2 },
}

function ValidacionBadge({ validacion, tieneEvidencia }: {
  validacion?: Validacion | null
  tieneEvidencia: boolean
}) {
  // El "por qué" del Auditor se abre completo con un toque (en celular no hay tooltip).
  const [abierto, setAbierto] = useState(false)
  const estado: ValidacionEstado = validacion?.estado ?? "sin_revisar"
  // Sin evidencia y sin revisar: no ensuciamos la celda con un badge vacío.
  if (estado === "sin_revisar" && !tieneEvidencia) return null

  const { color, label, Icon } = VALIDACION[estado]
  const motivo = validacion?.motivo?.trim()

  return (
    <span className="inline-flex flex-col gap-0.5 min-w-0">
      <span
        title={motivo || label}
        className="inline-flex items-center gap-1 self-start rounded-full px-1.5 py-0.5 text-[10px] font-medium"
        style={{ color, backgroundColor: `${color}14`, border: `1px solid ${color}33` }}>
        <Icon className={`h-3 w-3 shrink-0 ${estado === "revisando" ? "animate-spin" : ""}`} />
        <span className="truncate">{label}</span>
      </span>
      {/* Si el Auditor lo revisó al subirlo, Todd ya lo explicó en su chat: se manda allá. */}
      {(estado === "parcial" || estado === "insuficiente" || estado === "sin_revisar")
        && validacion?.origen === "al_subir" ? (
        <button type="button" onClick={() => abrirTodd()}
          className="inline-flex items-center gap-1 self-start text-[11px] font-semibold rounded focus-visible:outline-none focus-visible:ring-2"
          style={{ color: BNAVY, outlineColor: BNAVY }}>
          <MessageSquare className="h-3 w-3" /> Ver lo que dijo Todd
        </button>
      ) : (estado === "insuficiente" || estado === "parcial") && motivo && (motivo.length > 90 ? (
        <button type="button" onClick={() => setAbierto(a => !a)} aria-expanded={abierto}
          className="text-left text-[11px] leading-snug rounded focus-visible:outline-none focus-visible:ring-2"
          style={{ color: MUTED, outlineColor: BNAVY }}>
          <span className={abierto ? "block" : "line-clamp-2"}>{motivo}</span>
          <span className="font-semibold" style={{ color: BNAVY }}>{abierto ? "Ver menos" : "Ver qué falta"}</span>
        </button>
      ) : (
        <span className="text-[11px] leading-snug" style={{ color: MUTED }}>{motivo}</span>
      ))}
    </span>
  )
}

// ── "¿Qué subo?": qué documento sirve, otras opciones y, sin documento, contarle a Todd ──
// Pedido del dueño de Gobernia: alguien sin experiencia no sabe qué subir, y si no tiene
// documento es mejor que le cuente a Todd qué hicieron (Todd lo guarda como evidencia).
function QueSubo({ tarea }: { tarea: BoardTask }) {
  const [open, setOpen] = useState(false)
  const [datos, setDatos] = useState<QueSubir | null>(null)
  const [cargando, setCargando] = useState(false)
  const [error, setError] = useState(false)
  const btnRef = useRef<HTMLButtonElement>(null)

  const abrir = async () => {
    setOpen(o => !o)
    if (datos || cargando) return
    setCargando(true); setError(false)
    try { setDatos(await getQueSubir(tarea.id)) } catch { setError(true) } finally { setCargando(false) }
  }
  const contarle = () => {
    setOpen(false)
    abrirTodd(`Para la tarea «${tarea.title}» no tengo documento. Esto es lo que hicimos: `)
  }
  const pide = datos?.pide || tarea.required_doc

  return (
    <>
      <button ref={btnRef} type="button" onClick={abrir} aria-haspopup="dialog" aria-expanded={open}
        className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2"
        style={{ color: BNAVY, outlineColor: BNAVY }}>
        <Info className="h-3.5 w-3.5" /> ¿Qué subo?
      </button>
      <MenuFlotante anchorRef={btnRef} open={open} onClose={() => setOpen(false)} ancho={300} altoEstimado={300}>
        <div role="dialog" aria-label="Qué documento subir"
          className="w-full rounded-xl shadow-lg p-3.5 space-y-2.5 text-xs leading-snug"
          style={{ border: `1px solid ${LINE}`, backgroundColor: SAND, color: INK }}>
          <div className="space-y-1">
            <p className="text-[10px] font-medium uppercase tracking-wider" style={{ color: MUTED }}>Qué subir</p>
            {pide ? <p>{pide}</p> : cargando ? null : <p>Un documento que muestre que la tarea se hizo.</p>}
          </div>
          {cargando && (
            <p className="flex items-center gap-1.5" style={{ color: MUTED }}>
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> Todd está viendo qué otras opciones sirven…
            </p>
          )}
          {datos && datos.alternativas.length > 0 && (
            <div className="space-y-1">
              <p className="text-[10px] font-medium uppercase tracking-wider" style={{ color: MUTED }}>También sirve</p>
              <ul className="list-disc pl-4 space-y-0.5">
                {datos.alternativas.map((a, i) => <li key={i}>{a}</li>)}
              </ul>
            </div>
          )}
          {error && <p style={{ color: "#b91c1c" }}>No pude cargar las opciones. Intenta de nuevo.</p>}
          <div className="pt-1 space-y-1.5" style={{ borderTop: `1px solid ${LINE}` }}>
            <p style={{ color: MUTED }}>¿No tienes ningún documento? No subas cualquier cosa:</p>
            <button type="button" onClick={contarle}
              className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white"
              style={{ backgroundColor: BNAVY }}>
              <MessageSquare className="h-3.5 w-3.5" /> Cuéntale a Todd qué hicieron
            </button>
          </div>
        </div>
      </MenuFlotante>
    </>
  )
}

// ── Celda de Documentos: subir evidencia, ver/descargar/borrar y estado de validación ──
function DocumentosCelda({ tarea, onRefresh }: {
  tarea: BoardTask
  onRefresh: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [lista, setLista] = useState<Evidence[] | null>(null)
  const [cargandoLista, setCargandoLista] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const verBtnRef = useRef<HTMLButtonElement>(null)

  const count = tarea.evidencias ?? 0

  // Desde el chat de Todd ("Subir otro documento"): se abre el selector de archivos de ESTA tarea.
  const celdaRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const onSubir = (e: Event) => {
      if ((e as CustomEvent<{ taskId: string }>).detail?.taskId !== tarea.id) return
      celdaRef.current?.scrollIntoView({ behavior: "smooth", block: "center" })
      inputRef.current?.click()
    }
    window.addEventListener("todd:subir", onSubir)
    return () => window.removeEventListener("todd:subir", onSubir)
  }, [tarea.id])

  const subir = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setBusy(true); setError(null)
    try {
      await uploadEvidence(tarea.id, file)
      avisarTodd({ texto: `Estoy leyendo «${file.name}»…`, leyendo: true })
      setLista(null)   // invalida la lista para que se recargue al abrir el popover
      onRefresh()      // refresca el tablero para que suba el conteo
    } catch (err: unknown) {
      setError(detalleError(err) ?? "No se pudo subir el documento.")
    } finally {
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ""
    }
  }

  const abrirLista = async () => {
    setOpen(true)
    if (lista === null) {
      setCargandoLista(true)
      try {
        setLista(await getEvidence(tarea.id))
      } catch {
        setError("No se pudieron cargar los documentos.")
      } finally {
        setCargandoLista(false)
      }
    }
  }

  const descargar = async (id: string) => {
    setError(null)
    try {
      const url = await downloadEvidenceUrl(id)
      window.open(url, "_blank", "noopener,noreferrer")
    } catch {
      setError("No se pudo abrir el documento.")
    }
  }

  const borrar = async (id: string) => {
    setError(null)
    setLista(l => (l ? l.filter(x => x.id !== id) : l))
    try {
      await deleteEvidence(id)
      onRefresh()
    } catch {
      setError("No se pudo borrar el documento.")
      setLista(null)
    }
  }

  return (
    <div ref={celdaRef} className="relative flex flex-col gap-1.5 min-w-0 w-full">
      <ValidacionBadge validacion={tarea.validacion} tieneEvidencia={count > 0} />

      <div className="flex items-center gap-2 flex-wrap">
        <button type="button" disabled={busy} onClick={() => inputRef.current?.click()}
          className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs font-medium transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2"
          style={{ border: `1px solid ${LINE}`, color: MUTED, outlineColor: BNAVY }}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
          {busy ? "Subiendo…" : "Subir"}
        </button>

        <QueSubo tarea={tarea} />

        {count > 0 && (
          <button ref={verBtnRef} type="button" onClick={abrirLista}
            aria-haspopup="dialog" aria-expanded={open}
            aria-label={`Ver ${count} ${count === 1 ? "documento" : "documentos"}`}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2"
            style={{ color: BNAVY, outlineColor: BNAVY }}>
            <Paperclip className="h-3.5 w-3.5" />
            {count}
          </button>
        )}
      </div>

      {error && <p className="text-[10px] leading-snug" style={{ color: "#b91c1c" }}>{error}</p>}

      <input ref={inputRef} type="file" className="hidden" onChange={subir}
        accept=".pdf,.png,.jpg,.jpeg,.xlsx,.xls,.docx,.pptx" />

      <MenuFlotante anchorRef={verBtnRef} open={open} onClose={() => setOpen(false)} ancho={288} altoEstimado={260}>
        <div role="dialog" aria-label="Documentos de la tarea"
          className="w-full rounded-xl shadow-lg p-3 space-y-2"
          style={{ border: `1px solid ${LINE}`, backgroundColor: SAND }}>
          <p className="text-[10px] font-medium uppercase tracking-wider" style={{ color: MUTED }}>Documentos</p>
          {cargandoLista ? (
            <div className="flex items-center justify-center py-3">
              <Loader2 className="h-4 w-4 animate-spin" style={{ color: MUTED }} />
            </div>
          ) : (lista && lista.length > 0) ? (
            <ul className="space-y-1.5">
              {lista.map(ev => (
                <li key={ev.id} className="flex items-center gap-2 rounded-lg px-2.5 py-1.5"
                  style={{ border: `1px solid ${LINE}`, backgroundColor: CARD }}>
                  <Paperclip className="h-3.5 w-3.5 shrink-0" style={{ color: MUTED }} />
                  <span className="flex-1 truncate text-xs" style={{ color: INK }} title={ev.filename}>{ev.filename}</span>
                  <button type="button" onClick={() => descargar(ev.id)}
                    aria-label={`Descargar ${ev.filename}`}
                    className="transition-colors focus-visible:outline-none focus-visible:ring-2 rounded"
                    style={{ color: BNAVY, outlineColor: BNAVY }}>
                    <Download className="h-3.5 w-3.5" />
                  </button>
                  <button type="button" onClick={() => borrar(ev.id)}
                    aria-label={`Borrar ${ev.filename}`}
                    className="transition-colors focus-visible:outline-none focus-visible:ring-2 rounded"
                    style={{ color: MUTED, outlineColor: "#5a6b82" }}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs py-1" style={{ color: MUTED }}>Sin documentos todavía.</p>
          )}
        </div>
      </MenuFlotante>
    </div>
  )
}

// ── Una fila de tarea (rejilla en desktop, bloque en móvil) ──
// ── Metadatos de agenda de gobierno (cada tarea = punto del Orden del Día).
// Chips dentro de la celda Tarea: se adaptan al estilo Monday sin tocar la rejilla.
const AGENDA_TYPE_META: Record<string, { label: string; color: string }> = {
  informacion:  { label: "Información",  color: "#5a6b82" },
  seguimiento:  { label: "Seguimiento",  color: "#5a6b82" },
  deliberacion: { label: "Deliberación", color: "#0f766e" },
  decision:     { label: "Decisión",     color: "#152742" },
}

// ── Texto que se corta a 1-2 líneas y se abre con un toque ("Ver más"), también en celular ──
// Solo muestra el botón si de verdad no cabe (lo mide el navegador al dibujarlo y al cambiar de tamaño).
function TextoPlegable({ lineas, className, style, children }: {
  lineas: 1 | 2
  className?: string
  style?: React.CSSProperties
  children: React.ReactNode
}) {
  const ref = useRef<HTMLSpanElement>(null)
  const [abierto, setAbierto] = useState(false)
  const [cortado, setCortado] = useState(false)

  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === "undefined") return
    // El observador avisa al empezar y cada vez que cambia el ancho de la columna.
    const ro = new ResizeObserver(() => setCortado(el.scrollHeight > el.clientHeight + 1))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  return (
    <div className={className} style={style}>
      <span ref={ref} className={abierto ? "block" : lineas === 1 ? "line-clamp-1" : "line-clamp-2"}>
        {children}
      </span>
      {(cortado || abierto) && (
        <button type="button" onClick={() => setAbierto(a => !a)} aria-expanded={abierto}
          className="mt-0.5 inline-flex items-center gap-0.5 text-[11px] font-semibold rounded focus-visible:outline-none focus-visible:ring-2"
          style={{ color: BNAVY, outlineColor: BNAVY }}>
          {abierto ? "Ver menos" : "Ver más"}
          <ChevronDown className={`h-3 w-3 transition-transform ${abierto ? "rotate-180" : ""}`} />
        </button>
      )}
    </div>
  )
}

function AgendaMeta({ tarea }: { tarea: BoardTask }) {
  const tipo = tarea.agenda_type ? AGENDA_TYPE_META[tarea.agenda_type] : undefined
  if (!tipo && !tarea.lead_agent && !tarea.decision_expected) return null
  return (
    <>
      {(tipo || tarea.lead_agent) && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {tipo && (
            <span className="rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide"
              style={{ color: tipo.color, backgroundColor: `${tipo.color}14`, border: `1px solid ${tipo.color}33` }}>
              {tipo.label}
            </span>
          )}
          {tarea.lead_agent && (
            <span className="rounded-full px-2 py-0.5 text-[10px] font-medium"
              style={{ color: BNAVY, backgroundColor: CARD, border: `1px solid ${LINE}` }}>
              Lidera {tarea.lead_agent}
            </span>
          )}
        </div>
      )}
      {tarea.decision_expected && (
        <TextoPlegable lineas={2} className="mt-1 text-[11px] leading-snug" style={{ color: MUTED }}>
          <span className="font-bold" style={{ color: "#152742" }}>Decisión esperada: </span>
          {tarea.decision_expected}
        </TextoPlegable>
      )}
    </>
  )
}

// ── Menú "⋯" de una tarea: "No puedo con esta tarea" (Todd propone cambiarla) y "Sacar del plan" ──
function MenuTarea({ tarea, onRefresh }: { tarea: BoardTask; onRefresh: () => void }) {
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)

  const noPuedo = () => {
    setOpen(false)
    abrirTodd(`No puedo con la tarea «${tarea.title}» porque `)
  }
  const sacar = async () => {
    setOpen(false)
    setError(null)
    try {
      await setTaskIncluida(tarea.id, false)  // pasa a «Pendientes fuera del plan»; ahí se puede «Activar»
      onRefresh()
    } catch {
      setError("No se pudo sacar del plan. Intenta de nuevo.")
    }
  }
  const opcion = "flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-white focus-visible:outline-none focus-visible:bg-white"

  return (
    <>
      <button ref={btnRef} type="button" onClick={() => setOpen(o => !o)}
        aria-label={`Opciones de la tarea ${tarea.title}`} aria-haspopup="menu" aria-expanded={open}
        className="absolute top-2 right-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md transition-colors hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2"
        style={{ color: MUTED, outlineColor: BNAVY }}>
        <Ellipsis className="h-4 w-4" />
      </button>
      {error && <p className="mt-1 text-[10px] leading-snug" style={{ color: "#b91c1c" }}>{error}</p>}
      <MenuFlotante anchorRef={btnRef} open={open} onClose={() => setOpen(false)} ancho={250} altoEstimado={130}>
        <div role="menu" className="w-full rounded-xl shadow-lg p-1.5" style={{ border: `1px solid ${LINE}`, backgroundColor: SAND }}>
          <button type="button" role="menuitem" onClick={noPuedo} className={opcion} style={{ color: INK }}>
            <MessageSquare className="h-3.5 w-3.5 mt-0.5 shrink-0" style={{ color: BNAVY }} />
            <span>
              <span className="block font-medium">No puedo con esta tarea</span>
              <span className="block text-[11px]" style={{ color: MUTED }}>Cuéntale a Todd por qué y te propone otra</span>
            </span>
          </button>
          {tarea.incluida !== false && (
            <button type="button" role="menuitem" onClick={sacar} className={opcion} style={{ color: INK }}>
              <LogOut className="h-3.5 w-3.5 mt-0.5 shrink-0" style={{ color: MUTED }} />
              <span>
                <span className="block font-medium">Sacar del plan</span>
                <span className="block text-[11px]" style={{ color: MUTED }}>Pasa a «Pendientes fuera del plan»</span>
              </span>
            </button>
          )}
        </div>
      </MenuFlotante>
    </>
  )
}

function TareaRow({ tarea, sugerencias, onEstado, onOwner, onRefresh }: {
  tarea: BoardTask
  sugerencias: string[]
  onEstado: (s: TaskStatus) => void
  onOwner: (owner: string, email: string | null) => void
  onRefresh: () => void
}) {
  const celdaBase = "px-4 py-2.5 flex items-center gap-2"

  return (
    <div id={`tarea-${tarea.id}`} className={`grid grid-cols-1 ${GRID_COLS} md:gap-x-1 md:items-stretch last:border-b-0`}
      style={{ borderBottom: `1px solid ${LINE}`, backgroundColor: CARD }}>
      {/* Tarea + objetivo — columna congelada a la izquierda */}
      <div className={`relative pl-4 pr-8 py-2.5 flex flex-col justify-center min-w-0 ${STICKY_TAREA}`}
        style={{ backgroundColor: CARD }}>
        <MenuTarea tarea={tarea} onRefresh={onRefresh} />
        <p className="text-[13px] font-medium leading-snug" style={{ color: INK }}>{tarea.title}</p>
        <AgendaMeta tarea={tarea} />
        {tarea.viene_de && (
          <span className="inline-flex items-center gap-1 mt-1 self-start rounded-full px-2 py-0.5 text-[10px] font-medium"
            style={{ color: "#5a6b82", backgroundColor: "#5a6b8214", border: "1px solid #5a6b8233" }}>
            <CornerDownRight className="h-3 w-3" />
            viene de {tarea.viene_de}
          </span>
        )}
        {tarea.objetivo && (
          <TextoPlegable lineas={1} className="text-[11px] leading-snug mt-0.5" style={{ color: MUTED }}>
            {tarea.objetivo}
          </TextoPlegable>
        )}
      </div>

      {/* Responsable (editable) */}
      <div className={`${celdaBase}`} style={{ backgroundColor: SAND }}>
        <EtiquetaMovil>Responsable</EtiquetaMovil>
        <ResponsableCelda owner={tarea.owner} ownerEmail={tarea.owner_email} sugerencias={sugerencias} onChange={onOwner} />
      </div>

      {/* Estado (celda rellena tipo Monday) */}
      <div className="flex flex-col">
        <span className="md:hidden px-4 pt-2.5 text-[10px] font-medium uppercase tracking-wider" style={{ color: MUTED }}>Estado</span>
        <EstadoCelda status={tarea.status} onChange={onEstado} />
      </div>

      {/* Vence */}
      <div className={`${celdaBase}`} style={{ backgroundColor: CARD }}>
        <EtiquetaMovil>Vence</EtiquetaMovil>
        <span className="text-xs" style={{ color: INK }}>
          {venceCorto(tarea.due_date) || <span style={{ color: MUTED }}>—</span>}
        </span>
      </div>

      {/* Prioridad */}
      <div className={`px-4 py-2.5 flex items-center gap-2`} style={{ backgroundColor: SAND }}>
        <EtiquetaMovil>Prioridad</EtiquetaMovil>
        <Prioridad nivel={tarea.priority} />
      </div>

      {/* Documentos (última columna: sin filete derecho) */}
      <div className={`px-4 py-2.5 flex items-start gap-2`} style={{ backgroundColor: CARD }}>
        <EtiquetaMovil>Documentos</EtiquetaMovil>
        <DocumentosCelda tarea={tarea} onRefresh={onRefresh} />
      </div>
    </div>
  )
}

// ── Barra "Sesionar" al pie de cada periodo (mes, trimestre o semestre) ──
function SesionarBarra({ label, unidad, actual, cargando, onClick }: {
  label: string; unidad: string; actual: boolean; cargando: boolean; onClick: () => void
}) {
  return (
    <button type="button" onClick={onClick} disabled={cargando}
      aria-label={`Sesionar ${label}: convocar al Consejo a evaluar este ${unidad}`}
      className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset hover:brightness-95"
      style={{
        borderTop: `1px solid ${LINE}`, outlineColor: BNAVY,
        backgroundColor: actual ? BNAVY : SAND, color: actual ? CARD : INK,
      }}>
      <span className="flex items-center gap-2.5 min-w-0">
        {cargando
          ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
          : <Gavel className="h-4 w-4 shrink-0" />}
        <span className="min-w-0">
          <span className="block text-sm font-bold truncate">Sesionar {label}</span>
          <span className="block text-[11px]" style={{ color: actual ? "rgba(255,255,255,.7)" : MUTED }}>
            El Consejo evalúa las tareas de este {unidad}
          </span>
        </span>
      </span>
      <ArrowRight className="h-4 w-4 shrink-0" />
    </button>
  )
}

// ── Encabezado de columnas (rejilla, solo desktop) ──
function EncabezadoColumnas() {
  const cols = ["Tarea", "Responsable", "Estado", "Vence", "Prioridad", "Documentos"]
  return (
    <div className={`hidden md:grid ${GRID_COLS} md:gap-x-1`}
      style={{ borderBottom: `1px solid ${LINE}`, backgroundColor: CARD }}>
      {cols.map((label, i) => (
        <span key={label}
          className={`px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider ${
            i === 0 ? STICKY_TAREA : ""}`}
          style={{ backgroundColor: SAND, color: MUTED }}>
          {label}
        </span>
      ))}
    </div>
  )
}

// ── Grupo de un mes ──
// Nombre del bloque según la periodicidad del plan (mes, trimestre o semestre).
const UNIDAD: Record<Periodicidad, string> = { mensual: "mes", trimestral: "trimestre", semestral: "semestre" }

function MesGrupo({ mes, index, unidad, sugerencias, onEstado, onOwner, onRefresh, onSesionar, sesionando }: {
  mes: BoardMes
  index: number
  unidad: string
  sugerencias: string[]
  onEstado: (taskId: string, s: TaskStatus) => void
  onOwner: (taskId: string, owner: string, email: string | null) => void
  onRefresh: () => void
  onSesionar: () => void
  sesionando: boolean
}) {
  const arrastradas = mes.es_mes_actual ? (mes.arrastradas ?? []) : []

  return (
    <section className="rounded-2xl overflow-hidden"
      style={{ border: `1px solid ${LINE}`, borderLeftWidth: 4, borderLeftColor: filete(index), backgroundColor: CARD }}>
      {/* Encabezado del mes */}
      <header className="flex items-center gap-3 px-4 py-3"
        style={{ borderBottom: `1px solid ${LINE}` }}>
        <h3 className="text-sm font-bold tracking-tight" style={{ color: INK }}>{mes.label}</h3>
        {mes.es_mes_actual && (
          <span className="text-[10px] font-medium px-2 py-0.5 rounded-full"
            style={{ backgroundColor: BNAVY, color: CARD }}>
            {unidad.charAt(0).toUpperCase() + unidad.slice(1)} actual
          </span>
        )}
        <span className="ml-auto text-xs" style={{ color: MUTED }}>
          {mes.tareas.length} {mes.tareas.length === 1 ? "tarea" : "tareas"}
        </span>
      </header>

      {/* La rejilla vive en su propio contenedor con scroll horizontal (la columna Tarea
          queda congelada); el body de la página nunca se desplaza a los lados. */}
      <div className="md:overflow-x-auto">
        <div className={GRID_MINW}>
          {/* Subgrupo: tareas arrastradas de meses anteriores (solo mes actual) */}
          {arrastradas.length > 0 && (
            <div style={{ borderBottom: `1px solid ${LINE}`, backgroundColor: "#5a6b8208" }}>
              <div className="px-4 py-2">
                <span className="text-[10px] font-medium uppercase tracking-wider" style={{ color: "#5a6b82" }}>
                  Por reprogramar · vienen de meses anteriores
                </span>
              </div>
              <div>
                {arrastradas.map(t => (
                  <TareaRow key={t.id} tarea={t} sugerencias={sugerencias}
                    onEstado={s => onEstado(t.id, s)} onOwner={(o, email) => onOwner(t.id, o, email)}
                    onRefresh={onRefresh} />
                ))}
              </div>
            </div>
          )}

          {/* Encabezado de columnas */}
          <EncabezadoColumnas />

          {/* Filas */}
          <div>
            {mes.tareas.map(t => (
              <TareaRow key={t.id} tarea={t} sugerencias={sugerencias}
                onEstado={s => onEstado(t.id, s)} onOwner={(o, email) => onOwner(t.id, o, email)}
                onRefresh={onRefresh} />
            ))}
          </div>
        </div>
      </div>

      {/* Sesionar este periodo: al pie de cada mes, trimestre o semestre */}
      <SesionarBarra label={mes.label} unidad={unidad} actual={mes.es_mes_actual}
        cargando={sesionando} onClick={onSesionar} />
    </section>
  )
}

// ── El tablero ──
export default function TableroPlan({ reloadSignal = 0 }: { reloadSignal?: number }) {
  const router = useRouter()
  const [meses, setMeses] = useState<BoardMes[]>([])
  const [periodicidad, setPeriodicidad] = useState<Periodicidad>("mensual")
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading")
  // Mes que se está sesionando (por month_index), para el estado de carga del botón.
  const [sesionandoMes, setSesionandoMes] = useState<number | null>(null)
  // Error al intentar sesionar (antes se tragaba en silencio y el botón "no hacía nada").
  const [sesionError, setSesionError] = useState<string | null>(null)
  // Recarga interna: sube al subir/borrar documentos para refrescar conteos.
  const [tick, setTick] = useState(0)
  const aliveRef = useRef(true)

  const refrescarTablero = () => setTick(t => t + 1)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  // Mientras el Auditor lee algún documento, el tablero se refresca solo hasta tener el veredicto.
  const hayRevisando = meses.some(m =>
    [...m.tareas, ...(m.arrastradas ?? [])].some(t => t.validacion?.estado === "revisando"))
  useEffect(() => {
    if (!hayRevisando) return
    const id = window.setTimeout(() => setTick(t => t + 1), 6000)
    return () => window.clearTimeout(id)
  }, [hayRevisando, tick])

  // Todd "vigila" lo que se sube: cuando el Auditor termina de leer un documento (la tarea pasa
  // de "revisando" a un veredicto), avisa con su globo, y la campanita y su chat se recargan.
  const estadosPrevios = useRef<Map<string, string>>(new Map())
  useEffect(() => {
    const previos = estadosPrevios.current
    const ahora = new Map<string, string>()
    for (const m of meses) {
      for (const t of [...m.tareas, ...(m.arrastradas ?? [])]) {
        const estado = t.validacion?.estado ?? "sin_revisar"
        ahora.set(t.id, estado)
        if (previos.get(t.id) === "revisando" && estado !== "revisando") {
          avisarTodd({ texto: textoDelAviso(estado, t.title, t.validacion) })
          nuevoMensajeDeTodd()
        }
      }
    }
    estadosPrevios.current = ahora
  }, [meses])

  // Desde el chat de Todd ("Subir otro documento" estando en otra página) se llega con ?tarea=…:
  // se baja hasta esa tarea y se marca un momento para que solo falte dar clic en «Subir».
  const yaMarcada = useRef(false)
  useEffect(() => {
    if (status !== "ready" || yaMarcada.current) return
    const id = new URLSearchParams(window.location.search).get("tarea")
    if (!id) return
    yaMarcada.current = true
    const fila = document.getElementById(`tarea-${id}`)
    if (!fila) return
    fila.scrollIntoView({ behavior: "smooth", block: "center" })
    fila.animate(
      [{ boxShadow: "inset 0 0 0 2px #152742" }, { boxShadow: "inset 0 0 0 2px #152742" }, { boxShadow: "inset 0 0 0 2px transparent" }],
      { duration: 4000, easing: "ease-out" },
    )
    window.history.replaceState(null, "", window.location.pathname)
  }, [status, meses])

  // Si Todd (el flotante) cambia una tarea, el tablero se refresca solo.
  useEffect(() => {
    const onCambio = () => setTick(t => t + 1)
    window.addEventListener("todd:tarea-cambiada", onCambio)
    return () => window.removeEventListener("todd:tarea-cambiada", onCambio)
  }, [])

  // Tareas que quedaron FUERA del plan al aprobar (pendientes sin ejecutar).
  const [pendientes, setPendientes] = useState<BoardTask[]>([])
  const [pendienteBusy, setPendienteBusy] = useState<string | null>(null)

  useEffect(() => {
    getBoardFull()
      .then(({ meses: m, pendientes: p, periodicidad: per }) => {
        if (!aliveRef.current) return
        setPeriodicidad(per)
        // Meses con tareas propias o con tareas arrastradas (mes actual).
        setMeses(m.filter(x => x.tareas.length > 0 || (x.arrastradas?.length ?? 0) > 0))
        setPendientes(p)
        setStatus("ready")
      })
      .catch(() => { if (aliveRef.current) setStatus("error") })
  }, [reloadSignal, tick])

  const activarPendiente = async (id: string) => {
    setPendienteBusy(id)
    try { await setTaskIncluida(id, true); refrescarTablero() }
    catch { /* el refresco no ocurre; la fila queda igual */ }
    finally { if (aliveRef.current) setPendienteBusy(null) }
  }

  const eliminarPendiente = async (id: string) => {
    if (!window.confirm("¿Eliminar esta tarea por completo? No se puede deshacer.")) return
    setPendienteBusy(id)
    try { await eliminarTarea(id); refrescarTablero() }
    catch { /* idem */ }
    finally { if (aliveRef.current) setPendienteBusy(null) }
  }

  // Responsables ya usados en el tablero (tareas + arrastradas), únicos y no vacíos.
  const sugerencias = useMemo(() => {
    const set = new Set<string>()
    for (const mes of meses) {
      for (const t of mes.tareas) if (t.owner?.trim()) set.add(t.owner.trim())
      for (const t of mes.arrastradas ?? []) if (t.owner?.trim()) set.add(t.owner.trim())
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "es"))
  }, [meses])

  // Sesionar un mes: crea/abre la sesión del Consejo y navega a la pantalla de sesión.
  const sesionarMes = async (mes: BoardMes) => {
    if (sesionandoMes !== null) return
    setSesionError(null)
    setSesionandoMes(mes.month_index)
    try {
      const id = await abrirSesionMes(mes.period_year, mes.period_month)
      router.push(`/dashboard/sesion/${id}`)
    } catch (err: unknown) {
      // El error ya no se traga: el cliente ve por qué no pudo sesionar.
      const detail = (err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail
      const msg = typeof detail === "string" ? detail
        : "No se pudo abrir la sesión del Consejo. Intenta de nuevo."
      if (aliveRef.current) { setSesionError(msg); setSesionandoMes(null) }
    }
  }

  // Aplica un parche a una tarea por id en tareas Y arrastradas de todos los meses.
  const parcharTarea = (taskId: string, patch: Partial<BoardTask>) => {
    setMeses(prev => prev.map(mes => ({
      ...mes,
      tareas: mes.tareas.map(t => t.id === taskId ? { ...t, ...patch } : t),
      arrastradas: mes.arrastradas?.map(t => t.id === taskId ? { ...t, ...patch } : t),
    })))
  }

  // Localiza el valor actual de un campo para poder revertir.
  const valorActual = <K extends keyof BoardTask>(taskId: string, key: K): BoardTask[K] | undefined => {
    for (const mes of meses) {
      const t = mes.tareas.find(x => x.id === taskId) ?? mes.arrastradas?.find(x => x.id === taskId)
      if (t) return t[key]
    }
    return undefined
  }

  // Cambio optimista de estado: aplica ya, revierte si el PATCH falla.
  const cambiarEstado = (taskId: string, next: TaskStatus) => {
    const previo = valorActual(taskId, "status")
    parcharTarea(taskId, { status: next })
    setTaskEstado(taskId, next).catch(() => {
      if (aliveRef.current && previo) parcharTarea(taskId, { status: previo })
    })
  }

  // Cambio optimista de responsable (y su correo): aplica ya, revierte si el PATCH falla.
  const cambiarOwner = (taskId: string, owner: string, email: string | null) => {
    const previoOwner = valorActual(taskId, "owner") ?? null
    const previoEmail = valorActual(taskId, "owner_email") ?? null
    parcharTarea(taskId, { owner, owner_email: email })
    setTaskOwner(taskId, owner, email).catch(() => {
      if (aliveRef.current) parcharTarea(taskId, { owner: previoOwner, owner_email: previoEmail })
    })
  }

  if (status === "loading") {
    return (
      <div className="rounded-2xl p-16 flex items-center justify-center"
        style={{ border: `1px solid ${LINE}` }}>
        <Loader2 className="h-6 w-6 animate-spin" style={{ color: MUTED }} />
      </div>
    )
  }

  if (status === "error") {
    return (
      <div className="rounded-2xl p-10 text-center space-y-1"
        style={{ border: `1px solid ${LINE}` }}>
        <p className="text-sm font-medium" style={{ color: INK }}>No se pudo cargar el tablero</p>
        <p className="text-xs" style={{ color: MUTED }}>Vuelve a intentarlo en un momento.</p>
      </div>
    )
  }

  if (meses.length === 0) {
    return (
      <div className="rounded-2xl p-12 flex flex-col items-center justify-center text-center gap-3"
        style={{ border: `1px solid ${LINE}` }}>
        <p className="text-sm font-medium" style={{ color: INK }}>Tu tablero está vacío</p>
        <p className="text-xs max-w-sm leading-relaxed" style={{ color: MUTED }}>
          Cuando generes tu plan estratégico, las tareas de cada mes aparecerán aquí para que las operes.
        </p>
        <Link href="/dashboard/plan"
          className="inline-flex items-center gap-2 text-xs font-medium px-4 py-2.5 rounded-xl transition-colors mt-1"
          style={{ backgroundColor: BNAVY, color: CARD }}>
          Generar mi plan <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    )
  }

  return (
    <div className="space-y-4">
      {/* Ayuda: qué es la columna Documentos y quién valida. */}
      <p className="flex items-start gap-2 text-xs leading-snug" style={{ color: MUTED }}>
        <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" style={{ color: MUTED }} />
        <span>
          Sube en <strong className="font-medium" style={{ color: INK }}>Documentos</strong> la evidencia de cada
          tarea; cada responsable también puede subirla desde el enlace de sus tareas. El Auditor la lee en cuanto
          se sube y te dice si tiene sustento.
        </span>
      </p>

      {sesionError && (
        <div role="alert" className="flex items-start gap-2 rounded-xl px-3.5 py-2.5 text-xs leading-snug"
          style={{ backgroundColor: "#5a6b8210", border: "1px solid #5a6b8233", color: "#5a6b82" }}>
          <Info className="h-3.5 w-3.5 mt-0.5 shrink-0" />
          <span>{sesionError}</span>
        </div>
      )}

      {meses.map((mes, i) => (
        <MesGrupo key={mes.month_index} mes={mes} index={i} unidad={UNIDAD[periodicidad]} sugerencias={sugerencias}
          onEstado={cambiarEstado} onOwner={cambiarOwner} onRefresh={refrescarTablero}
          onSesionar={() => sesionarMes(mes)} sesionando={sesionandoMes === mes.month_index} />
      ))}

      {/* ── Pendientes fuera del plan: las tareas que el usuario dejó sin
             elegir al aprobar el Plan anual. No se ejecutan ni cuentan para el
             avance — desde aquí se activan o se eliminan por completo. ── */}
      {pendientes.length > 0 && (
        <section className="rounded-2xl overflow-hidden" style={{ background: SAND, border: `1px solid ${LINE}` }}>
          <header className="flex items-center gap-3 px-4 py-3" style={{ borderBottom: `1px solid ${LINE}` }}>
            <Clock className="h-4 w-4 shrink-0" style={{ color: MUTED }} />
            <div className="min-w-0">
              <h3 className="text-sm font-bold" style={{ color: INK }}>
                Pendientes fuera del plan
                <span className="ml-2 text-xs font-bold tabular-nums" style={{ color: MUTED }}>{pendientes.length}</span>
              </h3>
              <p className="text-xs" style={{ color: MUTED }}>
                No se ejecutan este año. En algún punto se hacen: actívalas para meterlas al plan, o elimínalas si ya no aplican.
              </p>
            </div>
          </header>
          <ul>
            {pendientes.map(t => (
              <li key={t.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5"
                style={{ borderBottom: `1px solid ${LINE}`, background: CARD }}>
                <span className="min-w-0 flex-1 text-sm leading-snug" style={{ color: INK }}>
                  {t.title}
                  {t.viene_de && <span className="ml-2 text-[11px] font-semibold" style={{ color: MUTED }}>· {t.viene_de}</span>}
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <button type="button" onClick={() => activarPendiente(t.id)} disabled={pendienteBusy !== null}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:brightness-90 disabled:opacity-50"
                    style={{ background: BNAVY }}>
                    {pendienteBusy === t.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
                    Activar
                  </button>
                  <button type="button" onClick={() => eliminarPendiente(t.id)} disabled={pendienteBusy !== null}
                    aria-label={`Eliminar la tarea ${t.title}`}
                    className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors disabled:opacity-50"
                    style={{ border: `1px solid ${LINE}`, color: MUTED }}
                    onMouseEnter={e => { e.currentTarget.style.borderColor = "#b91c1c"; e.currentTarget.style.color = "#b91c1c" }}
                    onMouseLeave={e => { e.currentTarget.style.borderColor = LINE; e.currentTarget.style.color = MUTED }}>
                    <Trash2 className="h-3.5 w-3.5" />
                    Eliminar
                  </button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
