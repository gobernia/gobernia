"use client"

import { useEffect, useRef, useState, FormEvent } from "react"
import { useRouter } from "next/navigation"
import { Loader2, Send, Check, X, RefreshCw, Upload, MessageSquare } from "lucide-react"
import {
  ToddMensaje, ToddAccionCambio, ToddRevision,
  getMensajesTodd, streamMensajeTodd,
} from "@/lib/toddSecretario"
import { updateTask } from "@/lib/annualPlan"
import { cerrarTodd, pedirSubirDocumento } from "@/lib/toddEventos"

/**
 * Todd, el secretario del Consejo — chat permanente en el Centro de operaciones.
 *
 * Burbujas (tú a la derecha, Todd a la izquierda con avatar "T"), input abajo,
 * "Todd está escribiendo…", scroll al último mensaje. Cuando Todd propone cambiar
 * una tarea, aparece una tarjeta con Reemplazar / Descartar; al reemplazar, refresca
 * el tablero.
 */

const BIENVENIDA =
  "Soy Todd, tu secretario. Puedo decirte qué está atrasado, ayudarte a preparar la reunión, o proponerte cambiar una tarea que no puedas cumplir."

// ── Avatar "T" de Todd ──
function ToddAvatar() {
  return (
    <span className="h-7 w-7 rounded-full bg-[var(--gob-navy)] text-[var(--gob-bone)] text-xs font-bold flex items-center justify-center shrink-0">
      T
    </span>
  )
}

// ── Una burbuja de mensaje ──
/** Formato mínimo del chat: **negritas**, viñetas con guion y títulos # como texto en negrita.
 *  Construye nodos de React (nunca HTML crudo), así que es seguro con cualquier texto. */
function TextoTodd({ texto }: { texto: string }) {
  const enLinea = (t: string) =>
    t.split(/(\*\*[^*]+\*\*)/g).map((parte, i) =>
      parte.startsWith("**") && parte.endsWith("**") && parte.length > 4
        ? <strong key={i} className="font-semibold">{parte.slice(2, -2)}</strong>
        : parte)
  return (
    <>
      {texto.split("\n").map((linea, i) => {
        const l = linea.trimEnd()
        const vineta = /^\s*[-•*]\s+/.exec(l)
        if (vineta) return (
          <span key={i} className="flex gap-1.5 pl-1"><span aria-hidden>•</span><span>{enLinea(l.slice(vineta[0].length))}</span></span>
        )
        const titulo = /^\s*#{1,6}\s+/.exec(l)
        if (titulo) return <strong key={i} className="block font-semibold">{enLinea(l.slice(titulo[0].length))}</strong>
        if (/^\s*-{3,}\s*$/.test(l)) return null
        return <span key={i} className="block min-h-[0.6em]">{enLinea(l)}</span>
      })}
    </>
  )
}

function Burbuja({ mensaje }: { mensaje: ToddMensaje }) {
  const esUsuario = mensaje.role === "user"
  if (esUsuario) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-[var(--gob-navy)] text-[var(--gob-bone)] px-3.5 py-2.5 text-[13px] leading-[1.45] whitespace-pre-wrap">
          {mensaje.content}
        </div>
      </div>
    )
  }
  return (
    <div className="flex items-start gap-2">
      <ToddAvatar />
      <div className="max-w-[85%] rounded-2xl rounded-tl-md bg-[var(--gob-paper)] border border-[var(--gob-rule)] text-[var(--gob-ink)] px-3.5 py-2.5 text-[13px] leading-[1.45]">
        <TextoTodd texto={mensaje.content} />
      </div>
    </div>
  )
}

// ── Tarjeta de propuesta de cambio de tarea ──
function PropuestaCambio({ accion, onReemplazado, onDescartar }: {
  accion: ToddAccionCambio
  onReemplazado: () => void
  onDescartar: () => void
}) {
  const [guardando, setGuardando] = useState(false)
  const [error, setError] = useState(false)

  const reemplazar = async () => {
    setGuardando(true)
    setError(false)
    try {
      await updateTask(accion.task_id, {
        title: accion.propuesta.title,
        description: accion.propuesta.description ?? null,
      })
      onReemplazado()
    } catch {
      setGuardando(false)
      setError(true)
    }
  }

  return (
    <div className="ml-9 rounded-xl border border-[var(--gob-rule)] bg-white p-3.5 space-y-3">
      <div className="flex items-center gap-1.5">
        <RefreshCw className="h-3.5 w-3.5" style={{ color: "#b45309" }} />
        <span className="text-[10px] font-medium uppercase tracking-wider" style={{ color: "#b45309" }}>
          Todd propone cambiar esta tarea
        </span>
      </div>
      <div className="space-y-1">
        <p className="text-[13px] font-medium text-[var(--gob-ink)] leading-snug">{accion.propuesta.title}</p>
        {accion.propuesta.description && (
          <p className="text-xs text-[var(--gob-muted)] leading-snug">{accion.propuesta.description}</p>
        )}
      </div>
      {error && <p className="text-xs text-red-500">No se pudo reemplazar. Intenta de nuevo.</p>}
      <div className="flex items-center gap-2">
        <button type="button" onClick={reemplazar} disabled={guardando}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--gob-navy)] text-[var(--gob-bone)] px-3 py-1.5 text-xs font-medium hover:bg-[var(--gob-ink)] transition-colors disabled:opacity-60">
          {guardando ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Check className="h-3.5 w-3.5" />}
          Reemplazar
        </button>
        <button type="button" onClick={onDescartar} disabled={guardando}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--gob-rule)] text-[var(--gob-muted)] px-3 py-1.5 text-xs font-medium hover:border-[var(--gob-stone)] hover:text-[var(--gob-ink)] transition-colors disabled:opacity-60">
          <X className="h-3.5 w-3.5" />
          Descartar
        </button>
      </div>
    </div>
  )
}

// ── Respuestas rápidas al aviso de Todd cuando el Auditor revisó un documento ──
function RespuestasRevision({ revision, onResponder }: {
  revision: ToddRevision
  onResponder: (texto: string) => void
}) {
  const router = useRouter()
  const subirOtro = () => {
    cerrarTodd()
    // El tablero (Board IA) abre el selector de archivos de esa tarea. Si no está en pantalla,
    // se va al tablero y se marca la tarea para que solo falte dar clic en «Subir».
    if (window.location.pathname.startsWith("/dashboard/consejo")) pedirSubirDocumento(revision.task_id)
    else router.push(`/dashboard/consejo?tarea=${encodeURIComponent(revision.task_id)}`)
  }
  const boton = "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors"
  return (
    <div className="ml-9 flex flex-wrap gap-2">
      <button type="button" onClick={subirOtro}
        className={`${boton} bg-[var(--gob-navy)] text-[var(--gob-bone)] hover:bg-[var(--gob-ink)]`}>
        <Upload className="h-3.5 w-3.5" /> Subir otro documento
      </button>
      <button type="button"
        onClick={() => onResponder(`No tengo ese documento para «${revision.tarea}». ¿Qué otra cosa puedo usar?`)}
        className={`${boton} border border-[var(--gob-rule)] text-[var(--gob-ink)] hover:border-[var(--gob-stone)]`}>
        <MessageSquare className="h-3.5 w-3.5" /> No tengo ese documento
      </button>
    </div>
  )
}

export default function ToddSecretario({ onTareaCambiada, fill = false, borrador, pregunta }: {
  onTareaCambiada?: () => void
  /** Texto que llega ya escrito en la caja (el dueño lo completa y lo envía). */
  borrador?: string
  /** Pregunta que se le manda a Todd en cuanto carga el historial (la caja del Inicio). */
  pregunta?: string
  /** Si es true, Todd llena el alto de su contenedor (para el cajón lateral). */
  fill?: boolean
}) {
  const [mensajes, setMensajes] = useState<ToddMensaje[]>([])
  const [cargandoHistorial, setCargandoHistorial] = useState(true)
  const [texto, setTexto] = useState(borrador ?? "")
  const [escribiendo, setEscribiendo] = useState(false)
  const [propuesta, setPropuesta] = useState<ToddAccionCambio | null>(null)
  // Documento que Todd está leyendo en este momento (para el aviso "leyendo…").
  const [leyendo, setLeyendo] = useState<string | null>(null)

  const aliveRef = useRef(true)
  const scrollRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    aliveRef.current = true
    return () => { aliveRef.current = false }
  }, [])

  useEffect(() => {
    const cargar = () => getMensajesTodd()
      .then(m => {
        if (!aliveRef.current) return
        setMensajes(m)
      })
      .catch(() => {})
      .finally(() => {
        if (aliveRef.current) setCargandoHistorial(false)
      })
    cargar()
    // Todd dejó un mensaje solo (p. ej. al revisar un documento recién subido): se recarga el hilo.
    window.addEventListener("todd:nuevo-mensaje", cargar)
    return () => window.removeEventListener("todd:nuevo-mensaje", cargar)
  }, [])

  // Scroll al último mensaje al cambiar el hilo o el estado "escribiendo".
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [mensajes, escribiendo, propuesta])

  const enviar = async (e: FormEvent) => {
    e.preventDefault()
    await enviarTexto(texto.trim())
  }

  const enviarTexto = async (content: string) => {
    if (!content || escribiendo) return

    const ahora = new Date().toISOString()
    setMensajes(prev => [...prev, { role: "user", content, created_at: ahora }])
    setTexto("")
    setEscribiendo(true)
    setPropuesta(null)

    // La respuesta de Todd aparece mientras la escribe: se agrega una burbuja vacía y se
    // le va sumando texto. El aviso "escribiendo…" desaparece con el primer fragmento.
    let burbuja = false
    const sumar = (d: string) => {
      if (!burbuja) {
        burbuja = true
        const creada = new Date().toISOString()
        setMensajes(prev => [...prev, { role: "assistant", content: d, created_at: creada }])
        return
      }
      setMensajes(prev => {
        const copia = [...prev]
        const ult = copia[copia.length - 1]
        copia[copia.length - 1] = { ...ult, content: ult.content + d }
        return copia
      })
    }

    try {
      let fallo = false
      await streamMensajeTodd(content, ev => {
        if (!aliveRef.current) return
        if (ev.t === "texto") { setLeyendo(null); setEscribiendo(false); sumar(ev.d) }
        else if (ev.t === "leyendo") setLeyendo(ev.doc)
        else if (ev.t === "fin") {
          if (ev.accion && ev.accion.tipo === "proponer_cambio") setPropuesta(ev.accion)
          // Guardó lo que le contaron como «Avance contado a Todd»: el tablero lo muestra.
          if (ev.accion && ev.accion.tipo === "registrar_avance") onTareaCambiada?.()
        } else if (ev.t === "error") fallo = true
      })
      if (fallo) throw new Error("turno")
    } catch {
      if (!aliveRef.current) return
      sumar((burbuja ? "\n\n" : "") + "No pude terminar de responder. Intenta de nuevo en un momento.")
    } finally {
      if (aliveRef.current) { setEscribiendo(false); setLeyendo(null) }
    }
  }

  // La pregunta que llega del Inicio se envía UNA vez, ya cargado el historial (si se mandara
  // antes, el historial recién cargado la taparía).
  const preguntaEnviada = useRef<string | null>(null)
  useEffect(() => {
    const p = pregunta?.trim()
    if (!p || cargandoHistorial || preguntaEnviada.current === p) return
    preguntaEnviada.current = p
    void enviarTexto(p)
    // enviarTexto cambia en cada render; basta con reaccionar a la pregunta y al historial.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pregunta, cargandoHistorial])

  const hayHistorial = mensajes.length > 0
  // Los botones de respuesta solo van bajo el ÚLTIMO mensaje, si es un aviso de revisión que pide algo.
  const ultimo = mensajes[mensajes.length - 1]
  const revisionPendiente = !escribiendo && ultimo?.role === "assistant" && ultimo.revision
    && ultimo.revision.estado !== "validada" ? ultimo.revision : null

  return (
    <div className={`flex flex-col bg-white overflow-hidden ${
      fill
        ? "h-full"
        : "rounded-2xl border border-[var(--gob-rule)] h-[560px] max-h-[75vh]"}`}>
      {/* Encabezado */}
      <header className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--gob-rule)] bg-[var(--gob-paper)]">
        <ToddAvatar />
        <div className="min-w-0">
          <p className="text-sm font-bold text-[var(--gob-ink)] leading-none">Pregúntale a Todd</p>
          <p className="text-[11px] text-[var(--gob-muted)] mt-1 leading-none">Secretario del Consejo</p>
        </div>
      </header>

      {/* Hilo */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4 space-y-3">
        {cargandoHistorial ? (
          <div className="h-full flex items-center justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-[var(--gob-stone)]" />
          </div>
        ) : (
          <>
            {!hayHistorial && (
              <Burbuja mensaje={{ role: "assistant", content: BIENVENIDA, created_at: "" }} />
            )}
            {mensajes.map((m, i) => (
              <Burbuja key={`${m.created_at}-${i}`} mensaje={m} />
            ))}
            {revisionPendiente && (
              <RespuestasRevision revision={revisionPendiente} onResponder={t => void enviarTexto(t)} />
            )}
            {propuesta && (
              <PropuestaCambio
                accion={propuesta}
                onDescartar={() => setPropuesta(null)}
                onReemplazado={() => {
                  setPropuesta(null)
                  setMensajes(prev => [...prev, {
                    role: "assistant",
                    content: "Listo, reemplacé la tarea en tu tablero.",
                    created_at: new Date().toISOString(),
                  }])
                  onTareaCambiada?.()
                }}
              />
            )}
            {(escribiendo || leyendo) && (
              <div className="flex items-center gap-2 pl-9 text-xs text-[var(--gob-muted)]">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {leyendo ? `Todd está leyendo «${leyendo}»…` : "Todd está escribiendo…"}
              </div>
            )}
          </>
        )}
      </div>

      {/* Input */}
      <form onSubmit={enviar} className="border-t border-[var(--gob-rule)] p-3 flex items-end gap-2">
        <textarea
          value={texto}
          onChange={e => setTexto(e.target.value)}
          onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault()
              void enviar(e)
            }
          }}
          rows={borrador ? 2 : 1}
          autoFocus={!!borrador}
          onFocus={e => { const n = e.currentTarget.value.length; e.currentTarget.setSelectionRange(n, n) }}
          placeholder="Escríbele a Todd…"
          className="flex-1 resize-none max-h-28 rounded-xl border border-[var(--gob-rule)] bg-[var(--gob-paper)] px-3 py-2.5 text-[13px] text-[var(--gob-ink)] placeholder:text-[var(--gob-stone)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--gob-navy)]"
        />
        <button type="submit" disabled={!texto.trim() || escribiendo}
          aria-label="Enviar mensaje a Todd"
          className="shrink-0 inline-flex items-center justify-center h-10 w-10 rounded-xl bg-[var(--gob-navy)] text-[var(--gob-bone)] hover:bg-[var(--gob-ink)] transition-colors disabled:opacity-40">
          <Send className="h-4 w-4" />
        </button>
      </form>
    </div>
  )
}
