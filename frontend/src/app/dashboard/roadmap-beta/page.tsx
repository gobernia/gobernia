"use client"

import { useEffect, useRef, useState, type CSSProperties } from "react"
import Link from "next/link"
import { motion } from "framer-motion"
import { Loader2, ArrowRight, Map as MapIcon, CalendarCheck, Pencil, BadgeCheck, RotateCcw, Check, Download } from "lucide-react"
import { PageShell } from "@/components/ui/PageShell"
import { MiEstrategiaHeader } from "@/components/estrategia/MiEstrategiaHeader"
import { PestanasInternas } from "@/components/estrategia/PestanasInternas"
import {
  getRoadmap, saveRoadmap, getRoadmapEstado, validarRoadmap, reabrirRoadmap, downloadRoadmapPdf,
  type Roadmap, type Pilar, type RoadmapEstado,
} from "@/lib/roadmap"
import { aniosDelPlan, pilarColor, roadmapIsEmpty, splitLines, joinLines, padSlots, emptyKpi } from "@/components/roadmap/shared"

type CubicBezier = [number, number, number, number]
const EASE: CubicBezier = [0.22, 1, 0.36, 1]

// Paleta bento — mismos tokens del Inicio.
const PAPER = "#F2F2F0"
const INK   = "#0E1626"
const INK2  = "#39435A"
const MUTED = "#6E7686"
const CARD  = "#FFFFFF"
const SAND  = "#E8E3D8"
const BNAVY = "#152742"
const ACCENT = "#152742" // azul marino (brief Fase II: sin naranja)
const LINE  = "#E2E2DC"
const GREEN = "#0f766e"
const SANS: CSSProperties = { fontFamily: "var(--font-sans)" }

type AnioKey = "anio1" | "anio2" | "anio3"

type Tab = "resumen" | "pilares" | "indicadores" | "roadmap"
const TABS: { key: Tab; label: string }[] = [
  { key: "resumen", label: "Resumen" },
  { key: "pilares", label: "Pilares" },
  { key: "indicadores", label: "Indicadores" },
  { key: "roadmap", label: "Roadmap" },
]

export default function RoadmapBetaPage() {
  const [roadmap, setRoadmap] = useState<Roadmap | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [estado, setEstado] = useState<RoadmapEstado | null>(null)
  const [tab, setTab] = useState<Tab>("resumen")
  const [pilarSel, setPilarSel] = useState(0)
  const [descargando, setDescargando] = useState(false)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    getRoadmap()
      .then(r => { if (aliveRef.current) setRoadmap(r) })
      .catch(() => { if (aliveRef.current) setRoadmap(null) })
      .finally(() => { if (aliveRef.current) setLoaded(true) })
    getRoadmapEstado().then(e => { if (aliveRef.current) setEstado(e) }).catch(() => {})
    return () => { aliveRef.current = false }
  }, [])

  const hasRoadmap = !!roadmap && !roadmapIsEmpty(roadmap)
  const [, , anioFinal] = aniosDelPlan(roadmap?.anio_objetivo)

  const descargarPdf = async () => {
    setDescargando(true)
    try { await downloadRoadmapPdf() } catch { /* noop */ } finally { setDescargando(false) }
  }

  const abrirPilar = (i: number) => { setPilarSel(i); setTab("pilares") }

  return (
    <div className="min-h-dvh text-black antialiased" style={{ background: PAPER }}>
      <MiEstrategiaHeader
        title={hasRoadmap ? `Estrategia ${anioFinal - 2}–${anioFinal}` : "Estrategia a 3 años"}
        actions={
          hasRoadmap ? (
            <>
              <button onClick={descargarPdf} disabled={descargando}
                className="inline-flex items-center gap-2 rounded-full border px-4 py-2 text-[13px] font-medium text-gray-700 transition-colors disabled:opacity-50 hover:border-[#0E1626] hover:text-[#0E1626] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]"
                style={{ borderColor: LINE }}>
                {descargando ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                PDF
              </button>
              <Link
                href="/dashboard/plan-anual"
                className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-white transition-colors"
                style={{ background: ACCENT }}
              >
                <CalendarCheck className="h-3.5 w-3.5" /> Ir a mi Plan anual
              </Link>
            </>
          ) : undefined
        }
      />

      <main>
        <PageShell className="py-8">

          {/* Cargando */}
          {!loaded && (
            <div className="flex items-center justify-center rounded-[26px] p-16" style={{ background: CARD, border: `1px solid ${LINE}` }}>
              <Loader2 className="h-6 w-6 animate-spin" style={{ color: MUTED }} />
            </div>
          )}

          {/* Vacío */}
          {loaded && !hasRoadmap && (
            <div className="flex flex-col items-center gap-4 rounded-[26px] p-12 text-center sm:p-16" style={{ background: CARD, border: `1px solid ${LINE}` }}>
              <div className="flex h-14 w-14 items-center justify-center rounded-[26px] border-2" style={{ borderColor: LINE, color: MUTED }}>
                <MapIcon className="h-5 w-5" />
              </div>
              <div className="max-w-md space-y-1.5">
                <p className="text-base font-medium" style={{ ...SANS, color: INK }}>Todavía no hay una dirección a 3 años</p>
                <p className="text-sm leading-relaxed" style={{ color: INK2 }}>
                  Cuando generes tu plan, aquí verás — muy sencillo, año por año — a dónde apunta la
                  empresa en los próximos tres años. El detalle y las tareas viven en tu Plan anual.
                </p>
              </div>
              <Link
                href="/dashboard/plan"
                className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-medium text-white transition-colors"
                style={{ background: ACCENT }}
              >
                Generar mi plan <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          )}

          {loaded && hasRoadmap && (
            <>
              <PestanasInternas tabs={TABS} activa={tab} onChange={setTab} label="Partes de la estrategia" />

              {/* Estrategia en borrador: que no se pierda el paso de validarla */}
              {estado && estado.status !== "validado" && tab !== "pilares" && (
                <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-[20px] px-5 py-4" style={{ background: SAND }}>
                  <p className="text-[13px] leading-relaxed" style={{ color: INK2 }}>
                    Tu estrategia está en <span className="font-semibold" style={{ color: INK }}>borrador</span>. Revisa los pilares,
                    ajusta lo que haga falta y valídala para pasar al Plan anual.
                  </p>
                  <button type="button" onClick={() => setTab("pilares")}
                    className="inline-flex items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium text-white"
                    style={{ background: BNAVY }}>
                    Revisar pilares <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}

              <motion.div
                key={tab}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.35, ease: EASE }}
                className="space-y-8"
              >
                {tab === "resumen" && <ResumenEstrategia roadmap={roadmap!} onPilar={abrirPilar} />}
                {tab === "pilares" && (
                  <PilaresEstrategia roadmap={roadmap!} onChange={setRoadmap}
                    sel={pilarSel} onSel={setPilarSel} estado={estado} onEstado={setEstado} />
                )}
                {tab === "indicadores" && <Indicadores roadmap={roadmap!} />}
                {tab === "roadmap" && <RoadmapTresAnios roadmap={roadmap!} />}
              </motion.div>
            </>
          )}

        </PageShell>
      </main>
    </div>
  )
}

// ── Resumen ─────────────────────────────────────────────────────────────────
// Brief Fase II: primero Misión y Visión; debajo de la visión, sus metas (los
// KPIs, normalmente financieros) y los «Pilares estratégicos al <año>»; al final
// la ruta de los tres años en una línea por año.
function ResumenEstrategia({ roadmap, onPilar }: { roadmap: Roadmap; onPilar: (i: number) => void }) {
  const [a1, a2, a3] = aniosDelPlan(roadmap.anio_objetivo)
  const metas = (roadmap.metas_3anios ?? []).filter(m => m.meta?.trim())
  const compromisos = (roadmap.objetivos_estrategicos ?? []).map(o => o.trim()).filter(Boolean)
  const pilares = (roadmap.pilares ?? []).filter(p => p.nombre?.trim())
  const temas = roadmap.temas_por_anio ?? {}
  const ruta = [
    { n: a1, lema: temas.anio1, activo: true },
    { n: a2, lema: temas.anio2, activo: false },
    { n: a3, lema: temas.anio3, activo: false },
  ]

  return (
    <>
      {/* Misión y visión */}
      <section className="grid grid-cols-1 gap-4 md:grid-cols-5">
        <div className="rounded-[26px] p-[30px] md:col-span-2" style={{ background: CARD, border: `1px solid ${LINE}` }}>
          <p className="mb-3 text-[10px] font-medium uppercase tracking-widest" style={{ ...SANS, color: MUTED }}>Misión</p>
          <p className="text-sm leading-relaxed" style={{ ...SANS, color: INK }}>{roadmap.mision || "—"}</p>
        </div>
        <div className="rounded-[26px] p-[30px] md:col-span-3" style={{ background: BNAVY, color: "#fff" }}>
          <p className="mb-3 text-[10px] font-medium uppercase tracking-widest" style={{ ...SANS, color: "rgba(255,255,255,.6)" }}>Visión al {a3}</p>
          <p className="text-base font-medium leading-relaxed" style={SANS}>{roadmap.vision || "—"}</p>
        </div>
      </section>

      {/* Metas de la visión (KPIs) */}
      {(metas.length > 0 || compromisos.length > 0) && (
        <section className="space-y-3">
          <h2 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Metas de la visión</h2>
          {metas.length > 0 && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {metas.map((m, i) => (
                <div key={i} className="flex flex-col rounded-[22px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
                  <p className="text-sm font-semibold leading-snug" style={{ ...SANS, color: INK }}>{m.meta}</p>
                  {m.kpi && <p className="mt-1 text-xs" style={{ color: MUTED }}>{m.kpi}</p>}
                  <div className="mt-auto flex items-end gap-4 pt-4 text-xs" style={{ color: MUTED }}>
                    <div>
                      <p className="uppercase tracking-widest text-[9.5px]">Hoy</p>
                      <p className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: INK2 }}>{m.valor_actual || "—"}</p>
                    </div>
                    <ArrowRight className="mb-1 h-3.5 w-3.5" />
                    <div>
                      <p className="uppercase tracking-widest text-[9.5px]">Meta {a3}</p>
                      <p className="mt-0.5 text-sm font-semibold tabular-nums" style={{ color: m.target ? GREEN : MUTED }}>{m.target || "por definir"}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
          {compromisos.length > 0 && (
            <ol className="grid grid-cols-1 gap-x-8 gap-y-2.5 rounded-[22px] p-5 md:grid-cols-2" style={{ background: CARD, border: `1px solid ${LINE}` }}>
              {compromisos.map((c, i) => (
                <li key={i} className="flex items-start gap-3 text-sm leading-snug" style={{ color: INK }}>
                  <span className="shrink-0 pt-[1px] text-xs font-semibold tabular-nums" style={{ ...SANS, color: BNAVY }}>
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span>{c}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {/* Pilares estratégicos al año final: tarjetas breves, al tocar abren su detalle */}
      {pilares.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Pilares estratégicos al {a3}</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {pilares.map((p, i) => (
              <button key={i} type="button" onClick={() => onPilar(i)}
                className="group flex items-start gap-4 rounded-[22px] p-5 text-left transition-all hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]"
                style={{ background: CARD, border: `1px solid ${LINE}` }}>
                <span className="mt-0.5 text-xs font-semibold tabular-nums" style={{ color: pilarColor(i) }}>{String(i + 1).padStart(2, "0")}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold leading-tight" style={{ ...SANS, color: INK }}>{p.nombre}</span>
                  <span className="mt-1 block text-[13px] leading-snug line-clamp-2" style={{ color: INK2 }}>{p.descripcion || p.objetivo || ""}</span>
                </span>
                <ArrowRight className="mt-0.5 h-4 w-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" style={{ color: MUTED }} />
              </button>
            ))}
          </div>
        </section>
      )}

      {/* La ruta: una línea por año */}
      <section className="space-y-3">
        <h2 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Nuestra ruta estratégica</h2>
        <div className="divide-y rounded-[22px]" style={{ background: CARD, border: `1px solid ${LINE}`, borderColor: LINE }}>
          {ruta.map(y => (
            <div key={y.n} className="flex items-center gap-5 px-5 py-4" style={{ borderColor: LINE }}>
              <span className="text-base font-bold tabular-nums" style={{ ...SANS, color: y.activo ? BNAVY : MUTED }}>{y.n}</span>
              <span className="min-w-0 flex-1 text-sm font-medium" style={{ color: INK }}>{y.lema || "—"}</span>
              <span className="rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em]"
                style={y.activo ? { background: BNAVY, color: "#fff" } : { background: SAND, color: MUTED }}>
                {y.activo ? "En ejecución" : "Orientativo"}
              </span>
            </div>
          ))}
        </div>
        <p className="text-xs leading-relaxed" style={{ color: MUTED }}>
          Solo el año en curso se ejecuta (su detalle está en tu Plan anual); los otros dos son orientativos y se ajustan al cerrar cada año.
        </p>
      </section>
    </>
  )
}

// ── Indicadores ─────────────────────────────────────────────────────────────
// Los indicadores de cada pilar en una sola tabla: hoy → meta.
function Indicadores({ roadmap }: { roadmap: Roadmap }) {
  const filas = (roadmap.pilares ?? []).flatMap((p, pi) =>
    (p.kpis ?? []).filter(k => k.label?.trim()).map(k => ({ pilar: p.nombre || `Pilar ${pi + 1}`, pi, ...k })))
  if (filas.length === 0) {
    return <p className="text-sm" style={{ color: MUTED }}>Tus pilares todavía no tienen indicadores. Puedes agregarlos al editar cada pilar.</p>
  }
  return (
    <section className="overflow-hidden rounded-[22px]" style={{ background: CARD, border: `1px solid ${LINE}` }}>
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-[10px] uppercase tracking-widest" style={{ color: MUTED, background: SAND }}>
            <th className="px-5 py-3 font-medium">Indicador</th>
            <th className="hidden px-5 py-3 font-medium md:table-cell">Pilar</th>
            <th className="px-5 py-3 font-medium">Hoy</th>
            <th className="px-5 py-3 font-medium">Meta</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f, i) => (
            <tr key={i} className="border-t" style={{ borderColor: LINE }}>
              <td className="px-5 py-3.5" style={{ color: INK }}>
                <span className="mr-2 inline-block h-2 w-2 rounded-full align-middle" style={{ background: pilarColor(f.pi) }} />
                {f.label}
                <span className="mt-0.5 block text-xs md:hidden" style={{ color: MUTED }}>{f.pilar}</span>
              </td>
              <td className="hidden px-5 py-3.5 text-[13px] md:table-cell" style={{ color: INK2 }}>{f.pilar}</td>
              <td className="px-5 py-3.5 tabular-nums" style={{ color: INK2 }}>{f.actual || "—"}</td>
              <td className="px-5 py-3.5 font-semibold tabular-nums" style={{ color: f.meta ? GREEN : MUTED }}>{f.meta || "por definir"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}

// ── Los pilares de la estrategia ────────────────────────────────────────────
// Como en el Inicio: los 5 pilares en una fila (título + explicación, en
// grande); el seleccionado se pinta de azul, saca su pestañita y abre abajo
// SU ficha con estrategias e indicadores. Aquí además TODO es editable
// (mientras la estrategia esté en borrador) — este es el paso donde se valida
// la estrategia antes de generar el Plan anual.
function PilaresEstrategia({ roadmap, onChange, sel, onSel, estado, onEstado: setEstado }: {
  roadmap: Roadmap; onChange: (r: Roadmap) => void
  sel: number; onSel: (i: number) => void
  estado: RoadmapEstado | null; onEstado: (e: RoadmapEstado) => void
}) {
  const pilares = roadmap.pilares ?? []
  const [editando, setEditando] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [draft, setDraft] = useState<Pilar | null>(null)
  const [draftEstrategias, setDraftEstrategias] = useState("")

  if (pilares.length === 0) return null

  const activo = Math.min(sel, pilares.length - 1)
  const pilar = pilares[activo]
  const editable = estado?.status !== "validado"
  const num = String(activo + 1).padStart(2, "0")

  const seleccionar = (i: number) => {
    onSel(i)
    setEditando(false)
    setError(null)
  }

  const empezarEdicion = () => {
    setDraft({ ...pilar, kpis: padSlots(pilar.kpis, 3, emptyKpi) })
    setDraftEstrategias(joinLines(pilar.estrategias))
    setEditando(true)
    setError(null)
  }

  const guardar = async () => {
    if (!draft) return
    setSaving(true)
    setError(null)
    try {
      const nuevo: Pilar = {
        ...draft,
        nombre: draft.nombre.trim(),
        estrategias: splitLines(draftEstrategias),
        kpis: (draft.kpis ?? []).filter(k => k.label.trim()),
      }
      const r = await saveRoadmap({ ...roadmap, pilares: pilares.map((p, i) => (i === activo ? nuevo : p)) })
      onChange(r)
      setEditando(false)
    } catch {
      setError("No se pudo guardar. Intenta de nuevo.")
    } finally {
      setSaving(false)
    }
  }

  const validar = async () => {
    setSaving(true)
    setError(null)
    try {
      setEstado(await validarRoadmap())
      setEditando(false)
    } catch {
      setError("No se pudo validar la estrategia. Intenta de nuevo.")
    } finally {
      setSaving(false)
    }
  }

  const reabrir = async () => {
    setSaving(true)
    setError(null)
    try {
      setEstado(await reabrirRoadmap())
    } catch {
      setError("No se pudo reabrir la estrategia. Intenta de nuevo.")
    } finally {
      setSaving(false)
    }
  }

  const inputCls = "w-full rounded-[12px] px-3 py-2 text-[14px] focus-visible:outline-none focus-visible:ring-2"
  const inputStyle: CSSProperties = {
    background: "rgba(255,255,255,.08)", border: "1px solid rgba(255,255,255,.22)",
    color: "#fff",
  }

  return (
    <motion.section
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: EASE, delay: 0.1 }}
      className="space-y-4"
    >
      <div className="px-1">
        <p className="text-[10px] font-medium uppercase tracking-widest" style={{ ...SANS, color: MUTED }}>
          Los pilares de tu estrategia
        </p>
        <p className="mt-1 text-sm leading-relaxed" style={{ color: INK2, maxWidth: "48em" }}>
          Toca un pilar para abrir su detalle. Revisa y <span className="font-semibold" style={{ color: INK }}>edita lo que haga falta</span> —
          cuando todo esté como quieres, valida tu estrategia para pasar al Plan anual.
        </p>
      </div>

      {/* Fila de pilares: título + explicación, en grande. El activo se pinta
          de azul y conecta con la ficha de abajo. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {pilares.map((p, i) => {
          const esActivo = i === activo
          return (
            <button
              key={i}
              type="button"
              onClick={() => seleccionar(i)}
              aria-current={esActivo ? "true" : undefined}
              className="group relative flex min-h-[180px] cursor-pointer flex-col rounded-[26px] p-[26px] text-left transition-all duration-200 hover:-translate-y-0.5 hover:shadow-md"
              style={esActivo ? { background: BNAVY, color: "#fff" } : { background: i % 2 === 0 ? SAND : CARD, border: esActivo ? "none" : `1px solid ${LINE}` }}
            >
              <div className="text-xs font-semibold tabular-nums" style={{ color: esActivo ? "rgba(255,255,255,.6)" : ACCENT }}>
                {String(i + 1).padStart(2, "0")}
              </div>
              <div className="mt-2.5 text-base font-bold leading-tight tracking-tight" style={{ ...SANS, color: esActivo ? "#fff" : INK }}>
                {p.nombre || `Pilar ${i + 1}`}
              </div>
              <p className="mt-2 text-[13px] leading-snug line-clamp-3" style={{ color: esActivo ? "rgba(255,255,255,.75)" : INK2 }}>
                {p.descripcion || p.objetivo || ""}
              </p>
              {esActivo && (
                <span
                  aria-hidden
                  className="absolute left-1/2 -bottom-[8px] h-[18px] w-[18px] -translate-x-1/2 rotate-45 rounded-[4px]"
                  style={{ background: BNAVY }}
                />
              )}
            </button>
          )
        })}
      </div>

      {/* Ficha del pilar seleccionado (azul, ancho completo) */}
      <div key={activo} className="rounded-[26px] p-[30px]" style={{ background: BNAVY, color: "#fff" }}>
        {!editando ? (
          <>
            <div className="flex items-start gap-[18px]">
              <div className="shrink-0 pt-0.5 text-sm font-semibold tabular-nums" style={{ ...SANS, opacity: 0.45 }}>
                {num}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-bold leading-tight tracking-tight" style={SANS}>
                  {pilar.nombre || `Pilar ${activo + 1}`}
                </h3>
                {pilar.descripcion && (
                  <p className="mt-3 text-sm leading-relaxed" style={{ color: "rgba(255,255,255,.86)" }}>{pilar.descripcion}</p>
                )}
                {pilar.objetivo && (
                  <p className="mt-2 text-[14px] leading-relaxed" style={{ color: "rgba(255,255,255,.65)" }}>
                    <span className="font-bold" style={{ color: "rgba(255,255,255,.85)" }}>Objetivo: </span>{pilar.objetivo}
                  </p>
                )}
              </div>
              {editable && (
                <button
                  type="button"
                  onClick={empezarEdicion}
                  className="shrink-0 inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[12px] font-bold transition-all hover:brightness-95"
                  style={{ ...SANS, background: "#fff", color: BNAVY }}
                >
                  <Pencil className="h-3.5 w-3.5" /> Editar pilar
                </button>
              )}
            </div>

            <div className="mt-6 grid grid-cols-1 gap-5 border-t pt-5 sm:grid-cols-2" style={{ borderColor: "rgba(255,255,255,.16)" }}>
              <div>
                <div className="mb-3 text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>
                  Indicadores
                </div>
                {(pilar.kpis ?? []).filter(k => k.label).length > 0 ? (
                  <ul className="space-y-2">
                    {(pilar.kpis ?? []).filter(k => k.label).map((k, j) => (
                      <li key={j} className="relative py-1 pl-[18px] text-[14.5px] leading-snug">
                        <span className="absolute left-0 top-[11px] h-[7px] w-[7px] rounded-[2px]" style={{ background: "rgba(255,255,255,.6)" }} />
                        {k.label}
                        {(k.actual || k.meta) && (
                          <span className="ml-1.5 text-[12px] font-semibold" style={{ color: "rgba(255,255,255,.6)" }}>
                            · {k.actual || "—"} → {k.meta || "por definir"}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-[13px]" style={{ color: "rgba(255,255,255,.5)" }}>—</p>
                )}
              </div>
              <div>
                <div className="mb-3 text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>
                  Estrategias
                </div>
                {(pilar.estrategias ?? []).length > 0 ? (
                  <ol className="space-y-2">
                    {(pilar.estrategias ?? []).map((e, j) => (
                      <li key={j} className="flex gap-2.5 text-[14.5px] leading-snug">
                        <span className="shrink-0 font-bold tabular-nums" style={{ color: "rgba(255,255,255,.45)" }}>{j + 1}.</span>
                        {e}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="text-[13px]" style={{ color: "rgba(255,255,255,.5)" }}>—</p>
                )}
              </div>
            </div>

            {/* Los asuntos que el Consejo revisará en el año por este pilar */}
            {(pilar.temas_consejo ?? []).length > 0 && (
              <div className="mt-5 border-t pt-4" style={{ borderColor: "rgba(255,255,255,.16)" }}>
                <div className="mb-2.5 text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>
                  Temas para el Consejo
                </div>
                <div className="flex flex-wrap gap-2">
                  {(pilar.temas_consejo ?? []).map((t, j) => (
                    <span key={j} className="rounded-full px-3 py-1.5 text-[12.5px] font-medium leading-snug"
                      style={{ background: "rgba(255,255,255,.1)", border: "1px solid rgba(255,255,255,.2)" }}>
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          /* ── Modo edición: todo el pilar es editable ── */
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="text-sm font-semibold tabular-nums" style={{ ...SANS, opacity: 0.45 }}>{num}</div>
              <h3 className="text-base font-bold tracking-tight" style={SANS}>Editando pilar</h3>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>Título del pilar</span>
                  <input className={inputCls} style={inputStyle} value={draft?.nombre ?? ""} onChange={e => setDraft(d => d ? { ...d, nombre: e.target.value } : d)} />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>Explicación</span>
                  <textarea rows={3} className={inputCls} style={inputStyle} value={draft?.descripcion ?? ""} onChange={e => setDraft(d => d ? { ...d, descripcion: e.target.value } : d)} />
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>Objetivo</span>
                  <textarea rows={2} className={inputCls} style={inputStyle} value={draft?.objetivo ?? ""} onChange={e => setDraft(d => d ? { ...d, objetivo: e.target.value } : d)} />
                </label>
              </div>
              <div className="space-y-4">
                <label className="block">
                  <span className="mb-1.5 block text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>Estrategias — una por línea</span>
                  <textarea rows={5} className={inputCls} style={inputStyle} value={draftEstrategias} onChange={e => setDraftEstrategias(e.target.value)} />
                </label>
                <div>
                  <span className="mb-1.5 block text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.55)" }}>Indicadores (nombre · hoy · meta)</span>
                  <div className="space-y-2">
                    {(draft?.kpis ?? []).map((k, j) => (
                      <div key={j} className="grid grid-cols-[1fr_90px_90px] gap-2">
                        <input className={inputCls} style={inputStyle} placeholder="Indicador" value={k.label}
                          onChange={e => setDraft(d => d ? { ...d, kpis: (d.kpis ?? []).map((x, xi) => xi === j ? { ...x, label: e.target.value } : x) } : d)} />
                        <input className={inputCls} style={inputStyle} placeholder="Hoy" value={k.actual}
                          onChange={e => setDraft(d => d ? { ...d, kpis: (d.kpis ?? []).map((x, xi) => xi === j ? { ...x, actual: e.target.value } : x) } : d)} />
                        <input className={inputCls} style={inputStyle} placeholder="Meta" value={k.meta}
                          onChange={e => setDraft(d => d ? { ...d, kpis: (d.kpis ?? []).map((x, xi) => xi === j ? { ...x, meta: e.target.value } : x) } : d)} />
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-4 border-t pt-4" style={{ borderColor: "rgba(255,255,255,.16)" }}>
              <button
                type="button"
                onClick={guardar}
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-bold text-white transition-colors hover:brightness-90 disabled:opacity-50"
                style={{ ...SANS, background: ACCENT }}
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Guardar cambios
              </button>
              <button
                type="button"
                onClick={() => setEditando(false)}
                disabled={saving}
                className="text-[13px] font-semibold transition-colors hover:text-white"
                style={{ ...SANS, color: "rgba(255,255,255,.6)" }}
              >
                Cancelar
              </button>
            </div>
          </div>
        )}
      </div>

      {error && <p className="px-1 text-sm" style={{ color: "#dc2626" }}>{error}</p>}

      {/* Validación de la estrategia */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-[26px] px-[30px] py-5" style={{ background: SAND }}>
        {estado?.status === "validado" ? (
          <>
            <div className="flex items-center gap-3">
              <BadgeCheck className="h-5 w-5 shrink-0" style={{ color: "#0f766e" }} />
              <p className="text-[14.5px] font-semibold" style={{ ...SANS, color: INK }}>
                Estrategia validada{estado.validated_at ? ` el ${new Date(estado.validated_at).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" })}` : ""}.
                <span className="ml-1 font-normal" style={{ color: INK2 }}>Para editarla, reábrela.</span>
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={reabrir}
                disabled={saving}
                className="inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[12px] font-bold transition-colors disabled:opacity-50"
                style={{ ...SANS, border: `1px solid ${INK}`, color: INK }}
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reabrir para editar
              </button>
              <Link
                href="/dashboard/plan-anual"
                className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-bold text-white transition-colors hover:brightness-90"
                style={{ ...SANS, background: ACCENT }}
              >
                Ir a mi Plan anual <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          </>
        ) : (
          <>
            <p className="text-[14.5px] leading-relaxed" style={{ color: INK2, maxWidth: "40em" }}>
              <span className="font-bold" style={{ color: INK }}>Tu estrategia está en borrador.</span>{" "}
              Revisa y edita tus pilares; cuando todo esté como quieres, valídala para continuar con tu Plan anual.
            </p>
            <button
              type="button"
              onClick={validar}
              disabled={saving || editando}
              className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-[13px] font-bold text-white transition-colors hover:brightness-90 disabled:opacity-50"
              style={{ ...SANS, background: ACCENT }}
            >
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <BadgeCheck className="h-4 w-4" />} Validar estrategia
            </button>
          </>
        )}
      </div>
    </motion.section>
  )
}

// El roadmap (brief Fase II): un solo hito por pilar por año, para entender la
// secuencia sin entrar a detalle. El hito es el titular de la fase del año; si
// no lo hay, el primer milestone. El detalle del año en curso vive en el Plan anual.
function hitoDelAnio(p: Pilar, key: AnioKey): string {
  return p.fases?.[key]?.titulo?.trim() || (p.milestones?.[key] ?? []).map(s => s.trim()).find(Boolean) || ""
}

function RoadmapTresAnios({ roadmap }: { roadmap: Roadmap }) {
  const [a1, a2, a3] = aniosDelPlan(roadmap.anio_objetivo)
  const temas = roadmap.temas_por_anio ?? {}
  const pilares = (roadmap.pilares ?? []).filter(p => p.nombre?.trim())
  const anios: { n: number; key: AnioKey; lema?: string; activo: boolean }[] = [
    { n: a1, key: "anio1", lema: temas.anio1, activo: true },
    { n: a2, key: "anio2", lema: temas.anio2, activo: false },
    { n: a3, key: "anio3", lema: temas.anio3, activo: false },
  ]

  return (
    <section className="space-y-4">
      <p className="max-w-3xl text-sm leading-relaxed" style={{ color: INK2 }}>
        Un hito por pilar cada año. Solo el <span className="font-semibold" style={{ color: INK }}>año en curso se ejecuta</span> — su
        detalle y sus tareas están en tu{" "}
        <Link href="/dashboard/plan-anual" className="font-medium underline" style={{ color: BNAVY }}>Plan anual</Link>;
        los años 2 y 3 son orientativos.
      </p>

      <div className="overflow-x-auto rounded-[22px]" style={{ background: CARD, border: `1px solid ${LINE}` }}>
        <table className="w-full min-w-[720px] text-left text-sm">
          <thead>
            <tr>
              <th className="w-[22%] px-5 py-4 align-bottom text-[10px] font-medium uppercase tracking-widest" style={{ color: MUTED, background: SAND }}>
                Pilar
              </th>
              {anios.map(y => (
                <th key={y.n} className="px-5 py-4 align-bottom" style={y.activo ? { background: BNAVY, color: "#fff" } : { background: SAND }}>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-base font-bold tabular-nums" style={{ ...SANS, color: y.activo ? "#fff" : INK }}>{y.n}</span>
                    <span className="rounded-full px-2 py-0.5 text-[9.5px] font-bold uppercase tracking-[0.12em]"
                      style={y.activo ? { background: "rgba(255,255,255,0.16)", color: "#fff" } : { background: CARD, color: MUTED }}>
                      {y.activo ? "En ejecución" : "Orientativo"}
                    </span>
                  </div>
                  {y.lema && (
                    <p className="mt-1 text-[13px] font-medium leading-snug" style={{ color: y.activo ? "rgba(255,255,255,0.85)" : INK2 }}>{y.lema}</p>
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pilares.map((p, pi) => (
              <tr key={pi} className="border-t align-top" style={{ borderColor: LINE }}>
                <td className="px-5 py-4">
                  <div className="border-l-2 pl-3" style={{ borderColor: pilarColor(pi) }}>
                    <p className="text-sm font-bold leading-tight" style={{ ...SANS, color: INK }}>{p.nombre}</p>
                  </div>
                </td>
                {anios.map(y => {
                  const hito = hitoDelAnio(p, y.key)
                  return (
                    <td key={y.n} className="px-5 py-4 text-[13px] leading-relaxed" style={{ color: hito ? INK2 : MUTED, background: y.activo ? "rgba(21,39,66,0.035)" : undefined }}>
                      {hito || "—"}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
