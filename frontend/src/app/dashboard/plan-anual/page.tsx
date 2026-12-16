"use client"

import { useEffect, useRef, useState, type CSSProperties } from "react"
import Link from "next/link"
import { motion } from "framer-motion"
import { Loader2, Check, ArrowRight, CalendarCheck, BadgeCheck, RotateCcw, AlertTriangle, ChevronRight } from "lucide-react"
import { PageShell, Prose } from "@/components/ui/PageShell"
import { MiEstrategiaHeader } from "@/components/estrategia/MiEstrategiaHeader"
import { PestanasInternas } from "@/components/estrategia/PestanasInternas"
import {
  getPlanAnual, aprobarPlanAnual, reabrirPlanAnual,
  type PlanAnual, type PilarAnual,
} from "@/lib/planAnual"
import { getRoadmap, type Roadmap } from "@/lib/roadmap"
import { aniosDelPlan } from "@/components/roadmap/shared"

type CubicBezier = [number, number, number, number]
const EASE: CubicBezier = [0.22, 1, 0.36, 1]

// Paleta bento — mismos tokens del Inicio.
const INK   = "#0E1626"
const INK2  = "#39435A"
const MUTED = "#6E7686"
const CARD  = "#FFFFFF"
const SAND  = "#E8E3D8"
const BNAVY = "#152742"
const ACCENT = "#152742" // azul marino (brief Fase II: sin naranja)
const LINE  = "#E2E2DC"
const SANS: CSSProperties = { fontFamily: "var(--font-sans)" }
const TEAL = "#0f766e"
const AMBER = "#5a6b82"
const NAVY = BNAVY

const MIN = 3
const MAX = 5

export default function PlanAnualPage() {
  const [plan, setPlan] = useState<PlanAnual | null>(null)
  const [roadmap, setRoadmap] = useState<Roadmap | null>(null)
  const [loaded, setLoaded] = useState(false)
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    Promise.all([getPlanAnual(), getRoadmap()])
      .then(([p, r]) => {
        if (aliveRef.current) {
          setPlan(p)
          setRoadmap(r)
        }
      })
      .catch(() => {
        if (aliveRef.current) {
          setPlan(null)
          setRoadmap(null)
        }
      })
      .finally(() => { if (aliveRef.current) setLoaded(true) })
    return () => { aliveRef.current = false }
  }, [])

  const disponibles = plan?.pilares_disponibles ?? []
  const sinPrioridades = loaded && !!plan && disponibles.length === 0 && !plan.aprobado
  const [anio] = roadmap ? aniosDelPlan(roadmap.anio_objetivo) : [new Date().getFullYear()]

  return (
    <div className="min-h-dvh text-black antialiased">
      <MiEstrategiaHeader title={`Plan anual${plan ? ` · ${anio}` : ""}`} />

      <main>
        <PageShell className="py-8 space-y-8">

          {!loaded && (
            <div className="flex items-center justify-center rounded-[26px] border p-16" style={{ background: CARD, borderColor: LINE }}>
              <Loader2 className="h-6 w-6 animate-spin" style={{ color: MUTED }} />
            </div>
          )}

          {/* Sin roadmap / sin prioridades */}
          {sinPrioridades && (
            <div className="flex flex-col items-center gap-4 rounded-[26px] border p-12 text-center sm:p-16" style={{ background: CARD, borderColor: LINE }}>
              <div className="flex h-14 w-14 items-center justify-center rounded-[26px] border-2" style={{ borderColor: LINE }}>
                <CalendarCheck className="h-5 w-5" style={{ color: MUTED }} />
              </div>
              <div className="max-w-md space-y-1.5">
                <p className="text-base font-medium" style={{ color: INK, ...SANS }}>Aún no hay prioridades para elegir</p>
                <p className="text-sm leading-relaxed" style={{ color: INK2 }}>
                  El Plan anual se arma con las prioridades de tu Roadmap. Genera primero tu plan
                  estratégico y aquí podrás elegir las 3 a 5 en las que trabajarás este año.
                </p>
              </div>
              <Link
                href="/dashboard/plan"
                className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-medium text-white transition-colors focus-visible:outline-2 focus-visible:outline-offset-2"
                style={{ background: ACCENT }}
              >
                Generar mi plan <ArrowRight className="h-4 w-4" />
              </Link>
            </div>
          )}

          {loaded && plan && !sinPrioridades && (
            plan.aprobado
              ? <PlanAprobado plan={plan} onChange={setPlan} aliveRef={aliveRef} lema={roadmap?.temas_por_anio?.anio1} />
              : <ModoSeleccion plan={plan} onChange={setPlan} aliveRef={aliveRef} />
          )}

        </PageShell>
      </main>
    </div>
  )
}

// ── Modo selección (plan NO aprobado) ─────────────────────────────
function ModoSeleccion({
  plan, onChange, aliveRef,
}: { plan: PlanAnual; onChange: (p: PlanAnual) => void; aliveRef: React.RefObject<boolean> }) {
  const disponibles = plan.pilares_disponibles
  const [sel, setSel] = useState<Set<number>>(new Set())
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const toggle = (indice: number) => {
    setError(null)
    setSel(prev => {
      const s = new Set(prev)
      if (s.has(indice)) s.delete(indice); else s.add(indice)
      return s
    })
  }

  const count = sel.size
  const tooMany = count > MAX
  const enRango = count >= MIN && count <= MAX

  // Selección por TAREA: ids desmarcadas dentro de los pilares elegidos.
  // No se ejecutan este año — quedan como pendientes en el Board IA.
  const [excluidas, setExcluidas] = useState<Set<string>>(new Set())
  const toggleTarea = (id: string) => {
    setExcluidas(prev => {
      const s = new Set(prev)
      if (s.has(id)) s.delete(id); else s.add(id)
      return s
    })
  }
  // Solo cuentan las exclusiones de pilares actualmente seleccionados.
  const excluidasVigentes = Array.from(excluidas).filter(id =>
    disponibles.some(p => sel.has(p.indice) && (p.tareas ?? []).some(t => t.id === id))
  )

  const aprobar = async () => {
    if (!enRango || saving) return
    setSaving(true)
    setError(null)
    try {
      const indices = Array.from(sel).sort((a, b) => a - b)
      const updated = await aprobarPlanAnual(indices, excluidasVigentes)
      if (aliveRef.current) onChange(updated)
    } catch (e: unknown) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      if (aliveRef.current) setError(detail ?? "No se pudo aprobar el plan. Intenta de nuevo.")
    } finally {
      if (aliveRef.current) setSaving(false)
    }
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: EASE }}
      className="space-y-6"
    >
      {/* Explicación */}
      <Prose>
        <p className="text-sm leading-relaxed" style={{ color: INK2 }}>
          Elige entre <span className="font-semibold" style={{ color: INK, ...SANS }}>3 y 5 prioridades</span> para trabajar
          este año. El Consejo dará seguimiento solo a estas, mes con mes, en el Board IA.
        </p>
      </Prose>

      {/* Tarjetas seleccionables */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {disponibles.map((p, i) => (
          <PilarSeleccionable
            key={p.indice}
            pilar={p}
            index={i}
            selected={sel.has(p.indice)}
            onToggle={() => toggle(p.indice)}
            excluidas={excluidas}
            onToggleTarea={toggleTarea}
          />
        ))}
      </div>

      {/* Barra de aprobación — pegada abajo para que el contador siempre esté a la vista */}
      <div className="sticky bottom-4 z-10">
        <div className="rounded-[26px] border p-4 shadow-sm backdrop-blur-md" style={{ background: `${CARD}/95`, borderColor: LINE }}>
          {tooMany && (
            <div
              className="mb-3 flex items-start gap-2 rounded-xl px-3 py-2.5 text-xs leading-relaxed"
              style={{ background: SAND, color: AMBER }}
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                Elegiste demasiadas. Si todo es prioridad, nada es prioridad — deja máximo {MAX}.
              </span>
            </div>
          )}
          {error && (
            <p className="mb-3 rounded-xl px-3 py-2.5 text-xs" style={{ background: "#fee2e2", color: "#dc2626" }}>{error}</p>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm">
              <span
                className="font-bold tabular-nums"
                style={{ color: tooMany ? AMBER : enRango ? TEAL : INK2 }}
              >
                {count}
              </span>
              <span style={{ color: INK2 }}> de {MIN}–{MAX} elegidas</span>
              {excluidasVigentes.length > 0 && (
                <span className="ml-2 text-xs" style={{ color: MUTED }}>
                  · {excluidasVigentes.length} tarea{excluidasVigentes.length === 1 ? "" : "s"} quedará{excluidasVigentes.length === 1 ? "" : "n"} pendiente{excluidasVigentes.length === 1 ? "" : "s"}
                </span>
              )}
            </p>
            <button
              onClick={aprobar}
              disabled={!enRango || saving}
              className="inline-flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-medium text-white transition-colors disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2"
              style={{ background: ACCENT }}
            >
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Aprobando…</>
                : <><Check className="h-4 w-4" /> Aprobar plan anual</>}
            </button>
          </div>
        </div>
      </div>
    </motion.div>
  )
}

function PilarSeleccionable({
  pilar, index, selected, onToggle, excluidas, onToggleTarea,
}: {
  pilar: PilarAnual; index: number; selected: boolean; onToggle: () => void
  excluidas: Set<string>; onToggleTarea: (id: string) => void
}) {
  const kpis = (pilar.kpis ?? []).filter(k => k.label).slice(0, 3)
  const desc = pilar.objetivo || pilar.descripcion
  const tareas = pilar.tareas ?? []
  const dentro = tareas.filter(t => !excluidas.has(t.id)).length
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onToggle}
      onKeyDown={e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onToggle() } }}
      aria-pressed={selected}
      className="group flex h-full cursor-pointer flex-col rounded-[26px] border-2 p-5 text-left transition-all focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]"
      style={
        selected
          ? { borderColor: NAVY, background: "#f4f7fb" }
          : { borderColor: "#e5e7eb", background: "#fff" }
      }
    >
      <div className="flex items-start justify-between gap-3">
        <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-gray-400">
          Prioridad {index + 1}
        </span>
        <span
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border-2 transition-colors"
          style={
            selected
              ? { background: NAVY, borderColor: NAVY, color: "#fff" }
              : { borderColor: "#d1d5db", color: "transparent" }
          }
        >
          <Check className="h-3.5 w-3.5" />
        </span>
      </div>
      <h3 className="mt-2 text-sm font-bold leading-tight text-black">
        {pilar.nombre || `Prioridad ${index + 1}`}
      </h3>
      {desc && (
        <p className="mt-1.5 text-xs leading-relaxed line-clamp-3" style={{ color: INK2 }}>{desc}</p>
      )}
      {kpis.length > 0 && (
        <div className="mt-3 border-t border-gray-100 pt-3">
          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.14em] text-gray-400">Indicadores</p>
          <ul className="space-y-1">
            {kpis.map((k, j) => (
              <li key={j} className="text-xs leading-snug text-gray-600">
                {k.label}
                {k.meta && <span className="text-gray-400"> · meta {k.meta}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Al elegir el pilar se abre la selección POR TAREA: las desmarcadas no
          se ejecutan este año — quedan como pendientes en el Board IA. */}
      {selected && tareas.length > 0 && (
        <div className="mt-3 border-t pt-3" style={{ borderColor: "rgba(21,39,66,0.15)" }}>
          <p className="mb-1.5 text-[10px] font-bold uppercase tracking-[0.14em]" style={{ color: NAVY }}>
            Tareas de este año · {dentro} de {tareas.length}
          </p>
          <ul className="space-y-0.5">
            {tareas.map(t => {
              const fuera = excluidas.has(t.id)
              return (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={e => { e.stopPropagation(); onToggleTarea(t.id) }}
                    aria-pressed={!fuera}
                    className="flex w-full items-start gap-2 rounded-lg px-1.5 py-1.5 text-left text-xs leading-snug transition-colors hover:bg-[rgba(21,39,66,0.05)]"
                    style={{ color: fuera ? "#9ca3af" : INK2 }}
                  >
                    <span
                      className="mt-[1px] flex h-4 w-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors"
                      style={fuera
                        ? { borderColor: "#d1d5db", color: "transparent", background: "#fff" }
                        : { borderColor: NAVY, background: NAVY, color: "#fff" }}
                    >
                      <Check className="h-3 w-3" />
                    </span>
                    <span className={fuera ? "line-through" : ""}>{t.title}</span>
                  </button>
                </li>
              )
            })}
          </ul>
          {dentro < tareas.length && (
            <p className="mt-1.5 text-[11px] leading-snug" style={{ color: "#9ca3af" }}>
              Las desmarcadas quedan como pendientes en el Board IA (no se ejecutan este año).
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// ── Plan aprobado ─────────────────────────────────────────────────
// Brief Fase II: Resumen (enfoque del año, avance y seguimiento por prioridad),
// Prioridades (detalle con indicadores y acciones; sin «Por qué importa» ni
// «Riesgos») e Indicadores (línea base → meta). El avance sale de las tareas
// vivas de cada prioridad (las que quedaron dentro del plan).
type TabPlan = "resumen" | "prioridades" | "indicadores"
const TABS_PLAN: { key: TabPlan; label: string }[] = [
  { key: "resumen", label: "Resumen" },
  { key: "prioridades", label: "Prioridades" },
  { key: "indicadores", label: "Indicadores" },
]

const ESTADO_TAREA: Record<string, { label: string; color: string; bg: string }> = {
  completada:  { label: "Hecha",      color: TEAL,    bg: "#E6F2F0" },
  en_progreso: { label: "En proceso", color: TEAL,    bg: "#F0F7F6" },
  pendiente:   { label: "Por iniciar", color: MUTED,  bg: "#F1F2F4" },
}
const estadoTarea = (s: string) => ESTADO_TAREA[s] ?? ESTADO_TAREA.pendiente

function avance(p: PilarAnual) {
  const tareas = (p.tareas ?? []).filter(t => t.incluida)
  const hechas = tareas.filter(t => t.status === "completada").length
  const enProceso = tareas.filter(t => t.status === "en_progreso").length
  return { total: tareas.length, hechas, enProceso, porIniciar: tareas.length - hechas - enProceso }
}
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 100) : 0)

function BarraAvance({ valor, alto = 8 }: { valor: number; alto?: number }) {
  return (
    <div className="w-full overflow-hidden rounded-full" style={{ background: "#ECEDEF", height: alto }}>
      <div className="h-full rounded-full transition-all" style={{ width: `${valor}%`, background: TEAL }} />
    </div>
  )
}

function PlanAprobado({
  plan, onChange, aliveRef, lema,
}: { plan: PlanAnual; onChange: (p: PlanAnual) => void; aliveRef: React.RefObject<boolean>; lema?: string }) {
  const [reopening, setReopening] = useState(false)
  const [tab, setTab] = useState<TabPlan>("resumen")
  const [sel, setSel] = useState(0)
  const aprobados = plan.pilares_aprobados

  const fecha = plan.aprobado_at
    ? new Date(plan.aprobado_at).toLocaleDateString("es-MX", { day: "numeric", month: "long", year: "numeric" })
    : null

  const reabrir = async () => {
    if (reopening) return
    setReopening(true)
    try {
      const updated = await reabrirPlanAnual()
      if (aliveRef.current) onChange(updated)
    } catch {
      if (aliveRef.current) setReopening(false)
    }
  }

  const abrir = (i: number) => { setSel(i); setTab("prioridades") }

  return (
    <div>
      <PestanasInternas tabs={TABS_PLAN} activa={tab} onChange={setTab} label="Partes del plan anual" />
      <motion.div
        key={tab}
        initial={{ opacity: 0, y: 10 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.35, ease: EASE }}
        className="space-y-6"
      >
        {tab === "resumen" && (
          <ResumenPlan plan={plan} lema={lema} fecha={fecha} reopening={reopening} onReabrir={reabrir} onAbrir={abrir} />
        )}
        {tab === "prioridades" && aprobados.length > 0 && (
          <DetallePrioridades aprobados={aprobados} sel={Math.min(sel, aprobados.length - 1)} onSel={setSel} />
        )}
        {tab === "indicadores" && <IndicadoresPlan aprobados={aprobados} />}
      </motion.div>
    </div>
  )
}

function Stat({ valor, label, color = INK }: { valor: string; label: string; color?: string }) {
  return (
    <div className="rounded-[22px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
      <p className="text-2xl font-semibold tabular-nums tracking-tight" style={{ ...SANS, color }}>{valor}</p>
      <p className="mt-1 text-xs" style={{ color: MUTED }}>{label}</p>
    </div>
  )
}

function ResumenPlan({
  plan, lema, fecha, reopening, onReabrir, onAbrir,
}: {
  plan: PlanAnual; lema?: string; fecha: string | null; reopening: boolean
  onReabrir: () => void; onAbrir: (i: number) => void
}) {
  const aprobados = plan.pilares_aprobados
  const porPrioridad = aprobados.map(avance)
  const total = porPrioridad.reduce((s, a) => s + a.total, 0)
  const hechas = porPrioridad.reduce((s, a) => s + a.hechas, 0)
  const enProceso = porPrioridad.reduce((s, a) => s + a.enProceso, 0)
  const porIniciar = total - hechas - enProceso
  const kpis = aprobados.flatMap(p => (p.kpis ?? []).filter(k => k.label))
  const conMeta = kpis.filter(k => k.meta?.trim()).length

  return (
    <>
      {/* Enfoque del año */}
      <section className="rounded-[26px] p-[30px]" style={{ background: NAVY, color: "#fff" }}>
        <p className="text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.6)" }}>Enfoque estratégico {plan.anio}</p>
        <p className="mt-2 text-lg font-semibold leading-snug" style={SANS}>{lema || "Tu plan del año"}</p>
        <p className="mt-2 text-sm" style={{ color: "rgba(255,255,255,.75)" }}>
          {aprobados.length} {aprobados.length === 1 ? "prioridad" : "prioridades"} en seguimiento
          {fecha ? ` · plan aprobado el ${fecha}` : ""}
        </p>
      </section>

      {/* Datos clave */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat valor={String(aprobados.length)} label="Prioridades del año" />
        <Stat valor={`${hechas} de ${total}`} label="Acciones hechas" color={hechas > 0 ? TEAL : INK} />
        <Stat valor={String(enProceso)} label="Acciones en proceso" color={enProceso > 0 ? TEAL : INK} />
        <Stat valor={`${conMeta} de ${kpis.length}`} label="Indicadores con meta definida" />
      </div>

      {/* Avance del año */}
      {total > 0 && (
        <section className="rounded-[22px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Avance de acciones del año</h2>
            <span className="text-lg font-semibold tabular-nums" style={{ ...SANS, color: TEAL }}>{pct(hechas, total)}%</span>
          </div>
          <div className="mt-3"><BarraAvance valor={pct(hechas, total)} /></div>
          <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs" style={{ color: INK2 }}>
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: TEAL }} />{hechas} hechas</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: "#7fb8b1" }} />{enProceso} en proceso</span>
            <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full" style={{ background: "#c4c8cf" }} />{porIniciar} por iniciar</span>
          </div>
        </section>
      )}

      {/* Seguimiento por prioridad */}
      <section className="space-y-3">
        <h2 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Seguimiento de prioridades</h2>
        <div className="space-y-2.5">
          {aprobados.map((p, i) => {
            const a = porPrioridad[i]
            return (
              <button key={p.indice} type="button" onClick={() => onAbrir(i)}
                className="group flex w-full items-center gap-4 rounded-[22px] p-5 text-left transition-all hover:-translate-y-0.5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]"
                style={{ background: CARD, border: `1px solid ${LINE}` }}>
                <span className="text-xs font-semibold tabular-nums" style={{ color: NAVY }}>{String(i + 1).padStart(2, "0")}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold leading-tight" style={{ ...SANS, color: INK }}>{p.nombre || `Prioridad ${i + 1}`}</span>
                  <span className="mt-1 block text-xs" style={{ color: MUTED }}>
                    {a.total > 0 ? `${a.hechas} de ${a.total} acciones hechas${a.enProceso ? ` · ${a.enProceso} en proceso` : ""}` : "Sin acciones todavía"}
                  </span>
                  <span className="mt-2.5 block"><BarraAvance valor={pct(a.hechas, a.total)} alto={6} /></span>
                </span>
                <ChevronRight className="h-4 w-4 shrink-0" style={{ color: MUTED }} />
              </button>
            )
          })}
        </div>
      </section>

      {/* Reabrir */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[22px] px-5 py-4" style={{ background: SAND }}>
        <p className="inline-flex items-center gap-2 text-[13px]" style={{ color: INK2 }}>
          <BadgeCheck className="h-4 w-4" style={{ color: TEAL }} />
          Plan anual aprobado{fecha ? ` el ${fecha}` : ""}. Para cambiar prioridades, reábrelo.
        </p>
        <button
          onClick={onReabrir}
          disabled={reopening}
          className="inline-flex items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2"
          style={{ borderColor: NAVY, color: NAVY }}
        >
          {reopening
            ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Reabriendo…</>
            : <><RotateCcw className="h-3.5 w-3.5" /> Reabrir para cambiar</>}
        </button>
      </div>
    </>
  )
}

function DetallePrioridades({ aprobados, sel, onSel }: { aprobados: PilarAnual[]; sel: number; onSel: (i: number) => void }) {
  const p = aprobados[sel]
  const kpis = (p.kpis ?? []).filter(k => k.label)
  const tareas = (p.tareas ?? []).filter(t => t.incluida)
  const a = avance(p)
  return (
    <>
      {/* Elegir prioridad */}
      <div className="flex flex-wrap gap-2">
        {aprobados.map((x, i) => (
          <button key={x.indice} type="button" onClick={() => onSel(i)}
            className="rounded-full border px-3.5 py-1.5 text-[13px] font-medium transition-colors"
            style={i === sel ? { background: NAVY, borderColor: NAVY, color: "#fff" } : { background: CARD, borderColor: LINE, color: INK2 }}>
            {String(i + 1).padStart(2, "0")} · {x.nombre || `Prioridad ${i + 1}`}
          </button>
        ))}
      </div>

      {/* Encabezado de la prioridad */}
      <section className="rounded-[26px] p-[30px]" style={{ background: NAVY, color: "#fff" }}>
        <p className="text-[10px] font-medium uppercase tracking-widest" style={{ color: "rgba(255,255,255,.6)" }}>
          Prioridad {String(sel + 1).padStart(2, "0")}
        </p>
        <h2 className="mt-2 text-lg font-semibold leading-snug" style={SANS}>{p.nombre || `Prioridad ${sel + 1}`}</h2>
        {(p.objetivo || p.descripcion) && (
          <p className="mt-2 text-sm leading-relaxed" style={{ color: "rgba(255,255,255,.78)" }}>{p.objetivo || p.descripcion}</p>
        )}
        {a.total > 0 && (
          <div className="mt-5 flex items-center gap-4">
            <div className="flex-1 overflow-hidden rounded-full" style={{ background: "rgba(255,255,255,.15)", height: 6 }}>
              <div className="h-full rounded-full" style={{ width: `${pct(a.hechas, a.total)}%`, background: "#5fc3b4" }} />
            </div>
            <span className="text-xs tabular-nums" style={{ color: "rgba(255,255,255,.8)" }}>{a.hechas} de {a.total} hechas</span>
          </div>
        )}
      </section>

      {/* Indicadores de la prioridad */}
      {kpis.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Indicadores de la prioridad</h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            {kpis.map((k, j) => (
              <div key={j} className="rounded-[22px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
                <p className="text-sm font-semibold" style={{ ...SANS, color: INK }}>{k.label}</p>
                <div className="mt-3 grid grid-cols-2 gap-3">
                  <div>
                    <p className="text-[9.5px] uppercase tracking-widest" style={{ color: MUTED }}>Línea base</p>
                    <p className="mt-0.5 text-base font-semibold tabular-nums" style={{ color: INK2 }}>{k.actual || "—"}</p>
                  </div>
                  <div>
                    <p className="text-[9.5px] uppercase tracking-widest" style={{ color: MUTED }}>Meta anual</p>
                    <p className="mt-0.5 text-base font-semibold tabular-nums" style={{ color: k.meta ? TEAL : MUTED }}>{k.meta || "por definir"}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Plan de acción y tareas */}
      <div className="grid gap-4 lg:grid-cols-2">
        {(p.estrategias ?? []).length > 0 && (
          <section className="rounded-[22px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
            <h3 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Plan de acción</h3>
            <ol className="mt-3 space-y-2">
              {(p.estrategias ?? []).map((s, j) => (
                <li key={j} className="flex gap-2.5 text-sm leading-relaxed" style={{ color: INK2 }}>
                  <span className="shrink-0 text-xs font-semibold tabular-nums pt-0.5" style={{ color: NAVY }}>{j + 1}.</span>
                  <span>{s}</span>
                </li>
              ))}
            </ol>
          </section>
        )}
        <section className="rounded-[22px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
          <div className="flex items-baseline justify-between gap-3">
            <h3 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Tareas</h3>
            <Link href="/dashboard/consejo" className="text-xs font-medium underline" style={{ color: NAVY }}>Ver en el Board</Link>
          </div>
          {tareas.length > 0 ? (
            <ul className="mt-3 divide-y" style={{ borderColor: LINE }}>
              {tareas.map(t => {
                const e = estadoTarea(t.status)
                return (
                  <li key={t.id} className="flex items-start justify-between gap-3 py-2.5" style={{ borderColor: LINE }}>
                    <span className="text-sm leading-snug" style={{ color: INK }}>{t.title}</span>
                    <span className="shrink-0 rounded-full px-2.5 py-0.5 text-[11px] font-medium" style={{ background: e.bg, color: e.color }}>{e.label}</span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="mt-3 text-sm" style={{ color: MUTED }}>Sin tareas todavía.</p>
          )}
        </section>
      </div>
    </>
  )
}

function IndicadoresPlan({ aprobados }: { aprobados: PilarAnual[] }) {
  const filas = aprobados.flatMap((p, i) =>
    (p.kpis ?? []).filter(k => k.label?.trim()).map(k => ({ prioridad: p.nombre || `Prioridad ${i + 1}`, ...k })))
  if (filas.length === 0) {
    return <p className="text-sm" style={{ color: MUTED }}>Tus prioridades todavía no tienen indicadores.</p>
  }
  return (
    <section className="overflow-hidden rounded-[22px]" style={{ background: CARD, border: `1px solid ${LINE}` }}>
      <table className="w-full text-left text-sm">
        <thead>
          <tr className="text-[10px] uppercase tracking-widest" style={{ color: MUTED, background: SAND }}>
            <th className="px-5 py-3 font-medium">Indicador</th>
            <th className="hidden px-5 py-3 font-medium md:table-cell">Prioridad</th>
            <th className="px-5 py-3 font-medium">Línea base</th>
            <th className="px-5 py-3 font-medium">Meta anual</th>
          </tr>
        </thead>
        <tbody>
          {filas.map((f, i) => (
            <tr key={i} className="border-t" style={{ borderColor: LINE }}>
              <td className="px-5 py-3.5" style={{ color: INK }}>
                {f.label}
                <span className="mt-0.5 block text-xs md:hidden" style={{ color: MUTED }}>{f.prioridad}</span>
              </td>
              <td className="hidden px-5 py-3.5 text-[13px] md:table-cell" style={{ color: INK2 }}>{f.prioridad}</td>
              <td className="px-5 py-3.5 tabular-nums" style={{ color: INK2 }}>{f.actual || "—"}</td>
              <td className="px-5 py-3.5 font-semibold tabular-nums" style={{ color: f.meta ? TEAL : MUTED }}>{f.meta || "por definir"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
