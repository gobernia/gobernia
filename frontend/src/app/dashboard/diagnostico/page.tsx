"use client"

import { useState, useEffect, useCallback, useRef, type CSSProperties } from "react"
import Link from "next/link"
import { motion } from "framer-motion"
import {
  Loader2, Sparkles, AlertCircle, Download, FileSearch, ChevronDown, ArrowRight,
  TrendingUp, Link2, ShieldAlert, Globe, Compass, AlertTriangle,
} from "lucide-react"
import { PageShell } from "@/components/ui/PageShell"
import { MiEstrategiaHeader } from "@/components/estrategia/MiEstrategiaHeader"
import { getRoadmap } from "@/lib/roadmap"
import { roadmapIsEmpty } from "@/components/roadmap/shared"
import { EsperaConsejo } from "@/components/ui/EsperaConsejo"
import {
  getDiagnostico, getDiagnosticoStatus, generateDiagnostico, downloadDiagnosticoPdf,
  type Diagnostico,
} from "@/lib/diagnostico"
import { getFoda, type Foda, type FodaOut } from "@/lib/foda"

type CubicBezier = [number, number, number, number]
const EASE: CubicBezier = [0.22, 1, 0.36, 1]

type View = "loading" | "none" | "generating" | "failed" | "active" | "error"
type Tab = "resumen" | "foda" | "entorno"
const TABS: { key: Tab; label: string }[] = [
  { key: "resumen", label: "Resumen" },
  { key: "foda", label: "FODA" },
  { key: "entorno", label: "Entorno" },
]

// Paleta por hex — Tailwind v4 no detecta clases dinámicas, así que los colores
// de acento se aplican con `style`. Mismos tokens del bento del Inicio.
const PAPER = "#F2F2F0"
const INK   = "#0E1626"
const INK2  = "#39435A"
const MUTED = "#6E7686"
const CARD  = "#FFFFFF"
const SAND  = "#E8E3D8"
const BNAVY = "#152742"
const LINE  = "#E2E2DC"
// Colores semánticos del FODA (se mantienen).
const GREEN = "#0f766e"
const AMBER = "#5a6b82"
const RED = "#b91c1c"
const RESUMEN_KEY = "resumen_ejecutivo"
// El CSS global pone h1/h2/h3 en serif (Newsreader). En el bento NO queremos
// serif: forzamos sans (Inter) en cada título, igual que el Inicio.
const SANS: CSSProperties = { fontFamily: "var(--font-sans)" }

// Botón "ver más / ver menos" — el mismo gesto en toda la página.
function VerMas({ open, onClick, more, color }: { open: boolean; onClick: () => void; more?: number; color: string }) {
  return (
    <button onClick={onClick}
      className="mt-3 self-start inline-flex items-center gap-1 text-xs font-medium hover:opacity-70 transition-opacity focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)] rounded"
      style={{ color }}>
      {open ? "Ver menos" : more ? `Ver ${more} más` : "Ver más"}
      <ChevronDown className={`h-3 w-3 transition-transform ${open ? "rotate-180" : ""}`} />
    </button>
  )
}

// Severidad de riesgos → color por hex.
const SEV_HEX: Record<string, { color: string; label: string }> = {
  alta: { color: RED, label: "Alta" },
  media: { color: AMBER, label: "Media" },
  baja: { color: "#6C6A66", label: "Baja" },
}
const sevHex = (s: string) => SEV_HEX[s] ?? SEV_HEX.media
const SEV_ORDER: Record<string, number> = { alta: 0, media: 1, baja: 2 }

// --- Resumen ejecutivo: el titular. Recuadro navy como el Inicio, con "ver más".
function ResumenEjecutivo({ body }: { body: string }) {
  const [open, setOpen] = useState(false)
  const paras = body.split("\n").map(p => p.trim()).filter(Boolean)
  const oneLine = paras.join(" ")
  const long = oneLine.length > 320 || paras.length > 2
  return (
    <section className="rounded-[26px] p-6 text-white" style={{ background: BNAVY }}>
      <p className="mb-2 text-[10px] font-medium uppercase tracking-widest text-white/60">Resumen ejecutivo</p>
      {open ? (
        <div className="space-y-2">
          {paras.map((p, i) => <p key={i} className="text-sm leading-relaxed text-white/90">{p}</p>)}
        </div>
      ) : (
        <p className="text-sm leading-relaxed text-white/90 line-clamp-4">{oneLine}</p>
      )}
      {long && <VerMas open={open} onClick={() => setOpen(o => !o)} color="rgba(255,255,255,0.75)" />}
    </section>
  )
}

// --- Riesgos compacto (color por severidad) --------------------------------
// En el Resumen: los riesgos que corre el modelo actual si no se hacen cambios.
function RiesgosBlock({ riesgos }: { riesgos: { riesgo: string; severidad: string }[] }) {
  const [open, setOpen] = useState(false)
  if (riesgos.length === 0) return null
  const CAP = 5
  const shown = open ? riesgos : riesgos.slice(0, CAP)
  const more = riesgos.length - CAP
  return (
    <section className="rounded-[26px] p-5 flex flex-col" style={{ background: CARD, border: `1px solid ${LINE}` }}>
      <div className="flex items-center gap-2 mb-3">
        <ShieldAlert className="h-4 w-4" style={{ color: AMBER }} />
        <h3 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Riesgos si no se hacen cambios</h3>
        <span className="ml-auto text-xs font-bold tabular-nums" style={{ color: AMBER, opacity: 0.55 }}>{riesgos.length}</span>
      </div>
      <ul className="space-y-2.5 flex-1">
        {shown.map((r, i) => {
          const m = sevHex(r.severidad)
          return (
            <li key={i} className="flex gap-2 text-sm text-[var(--gob-charcoal)]">
              <span className="mt-1.5 h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: m.color }} title={m.label} />
              <span className={`leading-snug ${open ? "" : "line-clamp-2"}`}>
                {r.riesgo}
                <span className="ml-1.5 text-[10px] font-medium uppercase tracking-wide" style={{ color: m.color }}>· {m.label}</span>
              </span>
            </li>
          )
        })}
      </ul>
      {more > 0 && <VerMas open={open} onClick={() => setOpen(o => !o)} more={more} color={AMBER} />}
    </section>
  )
}

// --- FODA 2×2: el protagonista ---------------------------------------------
// Arriba Fortalezas | Oportunidades, abajo Debilidades | Amenazas.
// Cada cuadrante con su color al ~8% de fondo, acento sólido, y "ver más" propio.
type QuadDef = { key: keyof Foda; label: string; sub: string; color: string; Icon: typeof TrendingUp }
const FODA_QUADS: QuadDef[] = [
  { key: "fortalezas", label: "Fortalezas", sub: "Interno · a favor", color: GREEN, Icon: TrendingUp },
  { key: "oportunidades", label: "Oportunidades", sub: "Externo · a favor", color: BNAVY, Icon: Compass },
  { key: "debilidades", label: "Debilidades", sub: "Interno · en contra", color: AMBER, Icon: AlertTriangle },
  { key: "amenazas", label: "Amenazas", sub: "Externo · en contra", color: RED, Icon: ShieldAlert },
]

function FodaQuadrant({ def, items }: { def: QuadDef; items: string[] }) {
  const [open, setOpen] = useState(false)
  const CAP = 4
  const shown = open ? items : items.slice(0, CAP)
  const more = items.length - CAP
  const { color, Icon } = def
  return (
    <div className="rounded-[26px] p-5 flex flex-col" style={{ backgroundColor: `${color}14`, border: `1px solid ${color}22` }}>
      <div className="flex items-center gap-2.5 mb-3">
        <span className="h-8 w-8 rounded-lg flex items-center justify-center shrink-0" style={{ backgroundColor: color }}>
          <Icon className="h-4 w-4 text-white" />
        </span>
        <div className="min-w-0">
          <h3 className="text-base font-bold tracking-tight" style={{ ...SANS, color }}>{def.label}</h3>
          <p className="text-[10px] font-medium uppercase tracking-[0.14em]" style={{ color, opacity: 0.6 }}>{def.sub}</p>
        </div>
        <span className="ml-auto text-xs font-bold tabular-nums" style={{ color, opacity: 0.5 }}>{items.length}</span>
      </div>
      {items.length > 0 ? (
        <ul className="space-y-2 flex-1">
          {shown.map((t, i) => (
            <li key={i} className="flex gap-2 text-sm text-[var(--gob-charcoal)]">
              <span className="mt-2 h-1 w-1 rounded-full shrink-0" style={{ backgroundColor: color }} />
              <span className={`leading-snug ${open ? "" : "line-clamp-2"}`}>{t}</span>
            </li>
          ))}
        </ul>
      ) : <p className="text-xs text-gray-400 italic flex-1">Sin elementos.</p>}
      {more > 0 && <VerMas open={open} onClick={() => setOpen(o => !o)} more={more} color={color} />}
    </div>
  )
}

function FodaSection({ foda }: { foda: Foda }) {
  return (
    <section className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {FODA_QUADS.map(def => (
          <FodaQuadrant key={def.key} def={def} items={(foda[def.key] as string[]) || []} />
        ))}
      </div>
      {foda.sintesis && (
        <div className="rounded-[26px] p-6 text-white" style={{ background: BNAVY }}>
          <p className="mb-2 text-[10px] font-medium tracking-widest uppercase text-white/60">Síntesis</p>
          <p className="text-sm leading-relaxed text-white/90">{foda.sintesis}</p>
        </div>
      )}
    </section>
  )
}

export default function DiagnosticoPage() {
  const [view, setView] = useState<View>("loading")
  const [diag, setDiag] = useState<Diagnostico | null>(null)
  const [foda, setFoda] = useState<FodaOut | null>(null)
  const [failReason, setFailReason] = useState<"datos" | "general" | null>(null)
  const [failDetail, setFailDetail] = useState<string | null>(null)
  const [downloading, setDownloading] = useState(false)
  const [segundos, setSegundos] = useState<number | null>(null)
  const [tab, setTab] = useState<Tab>("resumen")
  // El paso "análisis del entorno" sigue al Diagnóstico solo para clientes nuevos:
  // quien ya tiene su estrategia no necesita esa puerta (null = aún no sabemos).
  const [tieneEstrategia, setTieneEstrategia] = useState<boolean | null>(null)
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null)

  const stopPolling = useCallback(() => {
    if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null }
  }, [])

  const loadDiag = useCallback(async () => {
    const d = await getDiagnostico()
    setDiag(d)
    setView("active")
  }, [])

  const startPolling = useCallback(() => {
    stopPolling()
    pollRef.current = setInterval(async () => {
      try {
        const s = await getDiagnosticoStatus()
        if (s.status === "generating") setSegundos(s.segundos ?? null)
        if (s.status === "active") { stopPolling(); await loadDiag() }
        else if (s.status === "failed") { stopPolling(); setFailReason("general"); setView("failed") }
      } catch { /* reintenta en el próximo tick */ }
    }, 2500)
  }, [stopPolling, loadDiag])

  const init = useCallback(async () => {
    try {
      const s = await getDiagnosticoStatus()
      if (s.status === "generating") { setSegundos(s.segundos ?? null); setView("generating"); startPolling() }
      else if (s.status === "failed") { setView("failed") }
      else await loadDiag()
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status
      if (status === 404) setView("none")
      else setView("error")
    }
  }, [startPolling, loadDiag])

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { init(); return () => stopPolling() }, [init, stopPolling])

  // El FODA ahora es una sección del Diagnóstico. Lo traemos con el mismo fetch
  // que ya usa la app; si sigue generándose, reintentamos hasta que esté listo.
  useEffect(() => {
    let alive = true
    let t: ReturnType<typeof setTimeout> | null = null
    const tick = async () => {
      try {
        const d = await getFoda()
        if (!alive) return
        setFoda(d)
        if (d.status === "generating") t = setTimeout(tick, 4000)
      } catch { /* reintenta al recargar */ }
    }
    tick()
    return () => { alive = false; if (t) clearTimeout(t) }
  }, [])

  useEffect(() => {
    let alive = true
    getRoadmap()
      .then(r => { if (alive) setTieneEstrategia(!roadmapIsEmpty(r)) })
      .catch(() => { if (alive) setTieneEstrategia(false) })
    return () => { alive = false }
  }, [])

  const onGenerate = async () => {
    setView("generating")
    setFailReason(null); setFailDetail(null)
    try {
      await generateDiagnostico()
      startPolling()
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status
      const detail = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      if (status === 400) { setFailReason("datos"); setFailDetail(detail ?? null) }
      else setFailReason("general")
      setView("failed")
    }
  }

  const onDownload = async () => {
    setDownloading(true)
    try { await downloadDiagnosticoPdf() } catch { /* noop */ } finally { setDownloading(false) }
  }

  const header = (
    <MiEstrategiaHeader
      title="Diagnóstico"
      actions={view === "active" ? (
        <>
          <button onClick={onDownload} disabled={downloading}
            className="inline-flex items-center gap-2 rounded-full border px-4 py-2 text-[13px] font-medium text-gray-700 transition-colors disabled:opacity-50 hover:border-[#0E1626] hover:text-[#0E1626] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]"
            style={{ borderColor: LINE }}>
            {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            PDF
          </button>
          {tieneEstrategia === false && (
            <a href="/onboarding/todd/externo"
              className="inline-flex items-center gap-2 rounded-full bg-[#152742] px-4 py-2 text-[13px] font-bold tracking-wide text-white transition-colors hover:bg-[#1f3a5f] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]">
              <span className="hidden sm:inline">Continuar al análisis del entorno</span>
              <span className="sm:hidden">Continuar</span>
              <ArrowRight className="h-4 w-4" />
            </a>
          )}
        </>
      ) : undefined}
    />
  )

  if (view === "loading") {
    return <div className="min-h-dvh" style={{ background: PAPER }}>
      {header}
      <div className="flex items-center justify-center py-32">
        <Loader2 className="h-5 w-5 animate-spin text-gray-300" />
      </div>
    </div>
  }

  if (view === "generating") {
    return (
      <div className="min-h-dvh" style={{ background: PAPER }}>
        {header}
        <div className="flex flex-col items-center justify-center px-6 py-16">
          <EsperaConsejo
            eyebrow="Investigando"
            titulo="Tu Consejo está investigando tu empresa en la web"
            descripcion="Busca información real de tu empresa, tu competencia y tu mercado, y arma un diagnóstico con fuentes."
            pasos={[
              "Revisando tu sitio y tu presencia digital",
              "Buscando a tus competidores reales",
              "Tendencias de mercado y contexto económico",
              "Redactando tu diagnóstico con fuentes",
            ]}
            minutosTipicos={10}
            segundos={segundos}
            listo="Tu diagnóstico aparecerá aquí cuando esté listo."
          />
        </div>
      </div>
    )
  }

  if (view === "none" || view === "failed" || view === "error") {
    const isFail = view === "failed" || view === "error"
    const isDatos = isFail && failReason === "datos"
    return (
      <div className="min-h-dvh" style={{ background: PAPER }}>
        {header}
        <div className="flex flex-col items-center justify-center gap-6 px-6 py-24 text-center">
          <div className="w-14 h-14 rounded-[20px] border-2 border-gray-100 flex items-center justify-center">
            {isFail ? <AlertCircle className="h-5 w-5 text-red-400" /> : <FileSearch className="h-5 w-5 text-gray-300" />}
          </div>
          <div className="space-y-2 max-w-md">
            <p className="text-base font-medium text-black">
              {isDatos ? "Completa los datos de tu empresa"
                : isFail ? "No se pudo generar el diagnóstico"
                : "Genera tu diagnóstico estratégico"}
            </p>
            <p className="text-sm text-gray-500 leading-relaxed">
              {isDatos ? (failDetail ?? "Para investigar tu empresa necesito tu página web y tus competidores. Complétalos en tu onboarding.")
                : isFail ? "Algo falló al investigar. Puedes reintentarlo."
                : "Investigaré tu empresa en la web —presencia digital, competidores reales, mercado y contexto— y armaré un diagnóstico con fuentes. Tarda alrededor de 10 minutos."}
            </p>
          </div>
          {isDatos ? (
            <Link href="/dashboard/datos"
              className="inline-flex items-center gap-2 rounded-full bg-[#152742] text-white text-[13px] font-bold tracking-wide px-5 py-3 hover:bg-[#1f3a5f] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]">
              Completar mis datos
            </Link>
          ) : (
            <button onClick={onGenerate}
              className="inline-flex items-center gap-2 rounded-full bg-[#152742] text-white text-[13px] font-bold tracking-wide px-5 py-3 hover:bg-[#1f3a5f] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]">
              <Sparkles className="h-4 w-4" /> {isFail ? "Reintentar" : "Generar diagnóstico"}
            </button>
          )}
        </div>
      </div>
    )
  }

  const riesgos = [...(diag?.riesgos ?? [])].sort(
    (a, b) => (SEV_ORDER[a.severidad] ?? 1) - (SEV_ORDER[b.severidad] ?? 1))
  const sources = diag?.sources ?? []
  const allSections = (diag?.sections ?? []).filter(s => s.body)
  const resumen = allSections.find(s => s.key === RESUMEN_KEY)
  const contextSections = allSections.filter(s => s.key !== RESUMEN_KEY)
  const fodaActivo = foda?.status === "active" && !!foda.foda
  const fodaGenerando = foda?.status === "generating"

  // Contexto de mercado y, abajo, sus fuentes: va en Resumen y en su propia pestaña.
  const entorno = (
    <>
                {(contextSections.length > 0 || sources.length > 0) && (
                  <>
                    <h2 className="pt-4 text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Contexto de mercado</h2>
                    <div className="-mt-2 flex items-start gap-3 rounded-[20px] px-5 py-4 text-[13px] leading-relaxed" style={{ background: SAND, color: INK2 }}>
                      <Globe className="mt-0.5 h-4 w-4 shrink-0" style={{ color: BNAVY }} />
                      <p>
                        Esta parte viene de información pública en internet sobre tu empresa, tu competencia y tu mercado.
                        Úsala como punto de partida y revisa las fuentes antes de tomar decisiones con ella.
                      </p>
                    </div>
                  </>
                )}

                {contextSections.length > 0 ? (
                  <div className="grid gap-3 md:grid-cols-2">
                    {contextSections.map(s => (
                      <div key={s.key} className="rounded-[26px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
                        <h3 className="text-base font-bold leading-tight tracking-tight" style={{ ...SANS, color: INK }}>{s.title}</h3>
                        <div className="mt-3 space-y-3">
                          {s.body.split("\n").filter(p => p.trim()).map((p, j) => (
                            <div key={j} className="flex gap-3">
                              <span className="mt-1.5 h-2 w-2 rounded-full shrink-0" style={{ background: j % 2 === 0 ? BNAVY : MUTED }} />
                              <p className="text-sm leading-relaxed" style={{ color: INK2 }}>{p.trim()}</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}

                {sources.length > 0 && (
                  <div className="rounded-[26px] p-5" style={{ background: CARD, border: `1px solid ${LINE}` }}>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold tracking-tight" style={{ ...SANS, color: INK }}>Fuentes</h3>
                      <span className="rounded-full px-2 py-0.5 text-xs font-medium text-gray-500" style={{ background: SAND }}>{sources.length}</span>
                    </div>
                    <ul className="mt-3 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                      {sources.map((src, i) => (
                        <li key={i} className="flex items-start gap-2 text-[13px] text-gray-500">
                          <Link2 className="h-3.5 w-3.5 text-gray-300 mt-0.5 shrink-0" />
                          <a href={src.url} target="_blank" rel="noopener noreferrer"
                            className="hover:text-[var(--gob-navy)] underline decoration-gray-200 break-words focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]">
                            {src.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
    </>
  )

  return (
    <div className="min-h-dvh text-black antialiased" style={{ background: PAPER }}>
      {header}
      <main>
        <PageShell className="py-8">
          {/* Pestañas internas del Diagnóstico */}
          <div role="tablist" aria-label="Partes del diagnóstico" className="mb-6 inline-flex gap-1 rounded-full p-1" style={{ background: SAND }}>
            {TABS.map(t => {
              const activa = tab === t.key
              return (
                <button key={t.key} role="tab" aria-selected={activa} onClick={() => setTab(t.key)}
                  className="rounded-full px-4 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]"
                  style={activa ? { background: CARD, color: INK, boxShadow: "0 1px 2px rgba(14,22,38,.08)" } : { color: MUTED }}>
                  {t.label}
                </button>
              )
            })}
          </div>

          <motion.div
            key={tab}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.35, ease: EASE }}
            className="space-y-6"
          >
            {tab === "resumen" && (
              <>
                {resumen ? <ResumenEjecutivo body={resumen.body} /> : (
                  <p className="text-sm" style={{ color: MUTED }}>Aún no hay resumen ejecutivo. Regenera el diagnóstico para obtenerlo.</p>
                )}
                {riesgos.length > 0 && <RiesgosBlock riesgos={riesgos} />}
                {entorno}
              </>
            )}

            {tab === "foda" && (
              fodaActivo ? <FodaSection foda={foda!.foda!} /> : (
                <div className="flex items-center gap-3 rounded-[26px] p-6 text-sm" style={{ background: CARD, border: `1px solid ${LINE}`, color: MUTED }}>
                  {fodaGenerando ? <><Loader2 className="h-4 w-4 animate-spin" /> Tu FODA se está preparando…</> : "Tu FODA aparecerá aquí cuando Todd termine de armarlo contigo."}
                </div>
              )
            )}

            {tab === "entorno" && entorno}
          </motion.div>

          {/* Pie: regenerar */}
          <div className="mt-10 pt-4 border-t" style={{ borderColor: LINE }}>
            <button onClick={onGenerate}
              className="text-xs font-medium text-gray-400 hover:text-[var(--gob-navy)] transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)] rounded">
              Regenerar diagnóstico
            </button>
          </div>
        </PageShell>
      </main>
    </div>
  )
}
