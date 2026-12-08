"use client"

/**
 * Un acuerdo SUGERIDO por el Consejo, pendiente de que el dueño decida.
 *
 * Trae su explicación (qué se identificó, por qué se sugiere, qué busca mejorar) y tres caminos:
 * «Aceptar», «Ajustar y aceptar» (cambiar el texto, el responsable, la fecha o la prioridad antes)
 * y «Descartar». Solo lo aceptado se vuelve acuerdo de la empresa.
 */
import { useState } from "react"
import { Check, Loader2, RotateCcw, X } from "lucide-react"
import { decidirAcuerdo } from "@/lib/pm"
import {
  Acuerdo,
  PRIORIDADES,
  PRIORIDAD_COLOR,
  PRIORIDAD_LABEL,
  SugerenciaExplicada,
  colorDePilar,
  fechaInput,
  formatFecha,
  toPrioridad,
} from "./shared"

const PARTES: { clave: keyof SugerenciaExplicada; etiqueta: string }[] = [
  { clave: "situacion", etiqueta: "Qué se identificó" },
  { clave: "por_que",   etiqueta: "Por qué se sugiere" },
  { clave: "busca",     etiqueta: "Qué busca mejorar" },
]

const ETIQUETA = "block text-[10px] font-medium tracking-widest uppercase text-[var(--gob-muted)]"
const CAMPO =
  "w-full rounded-lg border border-[var(--gob-rule)] bg-white px-3 py-2 text-xs text-[var(--gob-ink)] " +
  "placeholder:text-[var(--gob-stone)] focus:border-[var(--gob-navy)] focus:outline-none transition-colors"

/** La explicación del Consejo. Los acuerdos de antes solo traen su «racional» (el porqué). */
export function ExplicacionAcuerdo({
  sugerencia,
  racional,
}: {
  sugerencia?: SugerenciaExplicada
  racional?: string
}) {
  const partes = PARTES.map(p => ({ ...p, texto: (sugerencia?.[p.clave] ?? "").trim() }))
  if (!partes.some(p => p.texto) && racional?.trim()) partes[1].texto = racional.trim()
  const visibles = partes.filter(p => p.texto)
  if (visibles.length === 0) return null
  return (
    <dl className="space-y-2 max-w-[72ch]">
      {visibles.map(p => (
        <div key={p.clave} className="grid gap-0.5 sm:grid-cols-[9.5rem_1fr] sm:gap-3">
          <dt className={`${ETIQUETA} sm:pt-0.5`}>{p.etiqueta}</dt>
          <dd className="text-xs leading-relaxed text-[var(--gob-charcoal)]">{p.texto}</dd>
        </div>
      ))}
    </dl>
  )
}

export function tieneExplicacion(a: Acuerdo): boolean {
  const s = a.sugerencia
  return Boolean(a.racional?.trim() || s?.situacion?.trim() || s?.por_que?.trim() || s?.busca?.trim())
}

function mensajeDeError(e: unknown, porDefecto: string): string {
  const r = (e as { response?: { status?: number; data?: { detail?: string } } })?.response
  if (r?.status === 409) return "Este acuerdo ya se decidió. Recarga la página para ver cómo quedó."
  return r?.data?.detail ?? porDefecto
}

export default function SugerenciaAcuerdo({
  acuerdo,
  pilaresDelRoadmap,
  onDecidido,
}: {
  acuerdo: Acuerdo
  pilaresDelRoadmap: string[]
  onDecidido: (acuerdo: Acuerdo) => void
}) {
  const [ajustando, setAjustando] = useState(false)
  const [enviando, setEnviando] = useState<"aceptado" | "descartado" | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [texto,     setTexto]     = useState(acuerdo.texto)
  const [nombre,    setNombre]    = useState(acuerdo.responsable_nombre ?? "")
  const [email,     setEmail]     = useState(acuerdo.responsable_email ?? "")
  const [fecha,     setFecha]     = useState(fechaInput(acuerdo.fecha_compromiso))
  const [prioridad, setPrioridad] = useState(toPrioridad(acuerdo.prioridad))

  const pilar = (acuerdo.pilar ?? "").trim()
  const color = pilar ? colorDePilar(pilar, pilaresDelRoadmap) : "#8E8B84"
  const prio  = toPrioridad(acuerdo.prioridad)
  const fechaSugerida = formatFecha(acuerdo.fecha_sugerida || acuerdo.fecha_compromiso)

  const decidir = async (decision: "aceptado" | "descartado", conAjustes = false) => {
    setEnviando(decision)
    setError(null)
    try {
      const actualizado = await decidirAcuerdo(acuerdo.id, conAjustes
        ? {
            decision,
            descripcion: texto.trim(),
            responsable_nombre: nombre.trim(),
            responsable_email: email.trim(),
            ...(fecha ? { fecha_compromiso: fecha } : {}),
            prioridad,
          }
        : { decision })
      onDecidido(actualizado)
    } catch (e: unknown) {
      setError(mensajeDeError(e, decision === "aceptado"
        ? "No se pudo aceptar el acuerdo. Intenta de nuevo."
        : "No se pudo descartar el acuerdo. Intenta de nuevo."))
    } finally {
      setEnviando(null)
    }
  }

  return (
    <li className="border-b border-[var(--gob-rule)] last:border-b-0 py-5 first:pt-0 last:pb-0">
      <div className="flex items-start gap-3">
        <span className="mt-2 h-1.5 w-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: color }} aria-hidden />
        <div className="min-w-0 flex-1 space-y-3">
          <p className="text-sm font-medium leading-relaxed text-[var(--gob-ink)] max-w-[80ch]">{acuerdo.texto}</p>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[10px] font-medium tracking-wide px-2 py-1 rounded-md"
              style={{ color, backgroundColor: `${color}14` }}>
              {pilar || "Transversal"}
            </span>
            <span className="text-[10px] font-medium tracking-wide px-2 py-1 rounded-md border"
              style={{ color: PRIORIDAD_COLOR[prio], borderColor: `${PRIORIDAD_COLOR[prio]}44` }}>
              {PRIORIDAD_LABEL[prio]}
            </span>
            {acuerdo.responsable_sugerido && (
              <span className="text-[10px] text-[var(--gob-muted)]">Responsable sugerido: {acuerdo.responsable_sugerido}</span>
            )}
            {fechaSugerida && (
              <span className="text-[10px] text-[var(--gob-muted)]">Fecha sugerida: {fechaSugerida}</span>
            )}
          </div>

          <ExplicacionAcuerdo sugerencia={acuerdo.sugerencia} racional={acuerdo.racional} />

          {!ajustando ? (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button type="button" onClick={() => decidir("aceptado")} disabled={enviando !== null}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--gob-navy)] px-3.5 py-2 text-xs font-medium text-[var(--gob-bone)] hover:bg-[var(--gob-ink)] transition-colors disabled:opacity-50">
                {enviando === "aceptado" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                Aceptar
              </button>
              <button type="button" onClick={() => { setError(null); setAjustando(true) }} disabled={enviando !== null}
                className="rounded-lg border border-[var(--gob-rule)] bg-white px-3.5 py-2 text-xs font-medium text-[var(--gob-ink)] hover:border-[var(--gob-navy)] transition-colors disabled:opacity-50">
                Ajustar y aceptar
              </button>
              <button type="button" onClick={() => decidir("descartado")} disabled={enviando !== null}
                className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium text-[var(--gob-muted)] hover:text-[#b91c1c] transition-colors disabled:opacity-50">
                {enviando === "descartado" ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
                Descartar
              </button>
            </div>
          ) : (
            <div className="rounded-xl border border-[var(--gob-rule)] bg-[var(--gob-paper)] p-4 space-y-3">
              <label className="block space-y-1">
                <span className={ETIQUETA}>Acuerdo</span>
                <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={2}
                  className={`${CAMPO} resize-y leading-relaxed`} />
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className={ETIQUETA}>Responsable</span>
                  <input value={nombre} onChange={e => setNombre(e.target.value)}
                    placeholder={acuerdo.responsable_sugerido || "Nombre y apellido"} className={CAMPO} />
                </label>
                <label className="space-y-1">
                  <span className={ETIQUETA}>Correo</span>
                  <input type="email" value={email} onChange={e => setEmail(e.target.value)}
                    placeholder="correo@empresa.com" className={CAMPO} />
                </label>
                <label className="space-y-1">
                  <span className={ETIQUETA}>Fecha de compromiso</span>
                  <input type="date" value={fecha} onChange={e => setFecha(e.target.value)} className={CAMPO} />
                </label>
                <div className="space-y-1">
                  <span className={ETIQUETA}>Prioridad</span>
                  <div className="flex gap-1.5">
                    {PRIORIDADES.map(p => (
                      <button key={p} type="button" onClick={() => setPrioridad(p)}
                        className="flex-1 rounded-lg border px-2 py-2 text-[11px] font-medium capitalize transition-colors"
                        style={prioridad === p
                          ? { borderColor: PRIORIDAD_COLOR[p], color: "#FBF8F3", backgroundColor: PRIORIDAD_COLOR[p] }
                          : { borderColor: "#D9D4CB", color: "#6C6A66", backgroundColor: "#fff" }}>
                        {p}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => decidir("aceptado", true)}
                  disabled={enviando !== null || !texto.trim()}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--gob-navy)] px-4 py-2 text-xs font-medium text-[var(--gob-bone)] hover:bg-[var(--gob-ink)] transition-colors disabled:opacity-50">
                  {enviando === "aceptado" ? <Loader2 className="h-3 w-3 animate-spin" /> : <Check className="h-3 w-3" />}
                  Aceptar acuerdo
                </button>
                <button type="button" onClick={() => setAjustando(false)} disabled={enviando !== null}
                  className="rounded-lg px-3 py-2 text-xs font-medium text-[var(--gob-muted)] hover:text-[var(--gob-ink)] transition-colors disabled:opacity-50">
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {error && <p className="text-xs" style={{ color: "#b91c1c" }}>{error}</p>}
        </div>
      </div>
    </li>
  )
}

/** Un acuerdo que el dueño descartó: queda a la vista por si cambia de opinión. */
export function AcuerdoDescartado({
  acuerdo,
  onDecidido,
}: {
  acuerdo: Acuerdo
  onDecidido: (acuerdo: Acuerdo) => void
}) {
  const [enviando, setEnviando] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const reconsiderar = async () => {
    setEnviando(true)
    setError(null)
    try {
      onDecidido(await decidirAcuerdo(acuerdo.id, { decision: "pendiente" }))
    } catch (e: unknown) {
      setError(mensajeDeError(e, "No se pudo regresar a las sugerencias. Intenta de nuevo."))
    } finally {
      setEnviando(false)
    }
  }

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-2.5">
      <p className="min-w-0 flex-1 text-xs leading-relaxed text-[var(--gob-muted)] max-w-[72ch]">{acuerdo.texto}</p>
      <button type="button" onClick={reconsiderar} disabled={enviando}
        className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--gob-navy)] hover:text-[var(--gob-ink)] transition-colors disabled:opacity-50">
        {enviando ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCcw className="h-3 w-3" />}
        Volver a considerar
      </button>
      {error && <p className="basis-full text-xs" style={{ color: "#b91c1c" }}>{error}</p>}
    </li>
  )
}
