"use client"

// INICIO — la página del Secretario (brief Fase II, dic 2026).
//   · Todd al centro: "¿En qué te puedo ayudar hoy?" con una caja tipo buscador.
//     Lo que escribes se le manda a Todd y abre su panel con la respuesta.
//   · Acciones de este mes con su avance (en verde lo que avanza; sin contadores
//     tipo "0 de 12" ni "ARRASTRADA" en rojo: acompañar, no presionar).
//   · Última minuta con su acta descargable.
//   · Sin tarjetas de acceso: las secciones viven en el menú de la izquierda.
// Quien no ha terminado la entrevista con Todd ve, en lugar de la caja, la
// invitación a terminarla. La "Estrategia de un vistazo" (misión, visión,
// compromisos) pasó a la pestaña Estrategia.

import { useEffect, useState, type CSSProperties, type FormEvent, type ReactNode } from "react"
import Link from "next/link"
import {
  ArrowRight, ArrowUp, ArrowUpRight, Loader2, FileText,
  CheckCircle2, CircleDot, Circle,
} from "lucide-react"
import SecretarioWelcome from "@/components/dashboard/SecretarioWelcome"
import { PageShell } from "@/components/ui/PageShell"
import { supabase } from "@/lib/supabase"
import { useOnboardingStore } from "@/lib/store"
import api from "@/lib/api"
import { getLogo } from "@/lib/logo"
import { getBoard, downloadSesionActaPdf, type BoardMes, type BoardTask } from "@/lib/board"
import { preguntarATodd } from "@/lib/toddEventos"

// ── Paleta sobria: azul marino y grises; verde solo para lo que avanza ──
const PAPER = "#F2F2F0"
const INK   = "#0E1626"
const INK2  = "#39435A"
const MUTED = "#6E7686"
const CARD  = "#FFFFFF"
const BNAVY = "#152742"
const LINE  = "#E2E2DC"
const SOFT  = "#F7F7F5"
const GREEN = "#0f766e"
const GREEN_BG = "#E6F2F0"
const SANS: CSSProperties = { fontFamily: "var(--font-sans)" }

const TILE = "rounded-[26px] p-[30px] relative overflow-hidden"

const ETAPAS_TOTAL = 8

// Preguntas de ejemplo bajo la caja: un clic y se le mandan a Todd.
const SUGERENCIAS = [
  "¿Qué tengo pendiente este mes?",
  "¿Cómo voy con mi plan?",
  "Necesito mover la fecha de una tarea",
]

function Eyebrow({ children, dark = false, className = "" }: { children: ReactNode; dark?: boolean; className?: string }) {
  return (
    <p
      className={`text-[10px] font-medium uppercase tracking-widest ${className}`}
      style={{ ...SANS, color: dark ? "rgba(255,255,255,.6)" : MUTED }}
    >
      {children}
    </p>
  )
}

function todayLabel(): string {
  const s = new Date().toLocaleDateString("es-MX", { weekday: "long", day: "numeric", month: "long" })
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function greeting(): string {
  const h = new Date().getHours()
  if (h < 12) return "Buenos días"
  if (h < 19) return "Buenas tardes"
  return "Buenas noches"
}

interface BoardSession {
  board_session_id: string
  period_year: number
  period_month: number
  period_label?: string
  status?: string
}

const STATUS_SESION: Record<string, string> = {
  draft: "Borrador", active: "Activa", completed: "Completada",
}

// Estado de una acción en palabras amables; el verde marca lo que avanza.
const ESTADO_ACCION: Record<string, { texto: string; color: string; Icon: typeof Circle }> = {
  completada:  { texto: "Hecha",      color: GREEN, Icon: CheckCircle2 },
  en_progreso: { texto: "En proceso", color: GREEN, Icon: CircleDot },
  pendiente:   { texto: "Por iniciar", color: MUTED, Icon: Circle },
}

// Lo que avanza va primero; lo hecho al final (ya no pide atención).
const ORDEN_ESTADO: Record<string, number> = { en_progreso: 0, pendiente: 1, completada: 2 }

export default function InicioPage() {
  const { completedStages, hydrate, reset } = useOnboardingStore()

  const [userEmail, setUserEmail] = useState<string | null>(null)
  const [userName, setUserName] = useState("")
  const [companyLogo, setCompanyLogo] = useState<string | null>(null)
  const [companyName, setCompanyName] = useState<string | null>(null)
  // Hasta saber si la entrevista está completa no se pinta ni la caja ni la invitación.
  const [sesionRevisada, setSesionRevisada] = useState(false)

  const [meses, setMeses] = useState<BoardMes[]>([])
  const [sessions, setSessions] = useState<BoardSession[]>([])
  const [downloadingActa, setDownloadingActa] = useState(false)
  const [pregunta, setPregunta] = useState("")

  useEffect(() => {
    getLogo().then(r => setCompanyLogo(r.logo)).catch(() => {})

    supabase.auth.getUser().then(({ data }) => {
      setUserEmail(data.user?.email ?? null)
      const meta = data.user?.user_metadata ?? {}
      setUserName(((meta.full_name ?? meta.name ?? "") as string).trim().split(/\s+/)[0] ?? "")
    })

    // La sesión de onboarding del usuario ACTUAL (va con su token). Sin sesión (usuario
    // nuevo → 204) se limpia el store para no arrastrar el avance de otra cuenta.
    api.get("/onboarding/my-session")
      .then(r => {
        const sid = r.data?.session_id
        if (sid) {
          hydrate(sid, r.data.completed_stages ?? [])
          api.get(`/onboarding/${sid}/summary`)
            .then(rr => setCompanyName(rr.data?.company_name ?? null))
            .catch(() => {})
        } else {
          reset()
        }
      })
      .catch(() => {})
      .finally(() => setSesionRevisada(true))

    getBoard().then(setMeses).catch(() => {})
    api.get("/board-sessions").then(r => setSessions(r.data)).catch(() => {})
  }, [hydrate, reset])

  const onboardingComplete = completedStages.length >= ETAPAS_TOTAL

  // ── Acciones del mes ─────────────────────────────────────
  const mesActual = meses.find(m => m.es_mes_actual) ?? meses[0]
  const accionesMes: BoardTask[] = mesActual
    ? [...(mesActual.arrastradas ?? []), ...mesActual.tareas]
        .sort((a, b) => (ORDEN_ESTADO[a.status] ?? 1) - (ORDEN_ESTADO[b.status] ?? 1))
    : []
  const avanzan = accionesMes.filter(t => t.status !== "pendiente").length

  const ultimaSesion = sessions[0] ?? null

  const descargarMinuta = async () => {
    if (!ultimaSesion || downloadingActa) return
    setDownloadingActa(true)
    try { await downloadSesionActaPdf(ultimaSesion.board_session_id) }
    catch { /* si el acta aún no se puede generar, no rompemos la vista */ }
    finally { setDownloadingActa(false) }
  }

  const preguntar = (texto: string) => {
    const t = texto.trim()
    if (!t) return
    preguntarATodd(t)
    setPregunta("")
  }
  const enviar = (e: FormEvent) => { e.preventDefault(); preguntar(pregunta) }

  return (
    <div className="min-h-dvh font-sans antialiased" style={{ background: PAPER, color: INK }}>

      {/* Bienvenida (solo mientras la entrevista no está completa) */}
      <SecretarioWelcome
        onboardingComplete={onboardingComplete}
        nextStageHref="/onboarding/todd"
        userKey={userEmail ?? ""}
        userName={userName}
      />

      <main>
        <PageShell className="py-8 space-y-4">

          {/* Saludo */}
          <div className="flex items-center gap-3.5 px-1 pb-2">
            {companyLogo && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={companyLogo}
                alt={companyName ?? "Logo de tu empresa"}
                className="h-9 w-9 shrink-0 rounded-lg border border-black/5 bg-white object-contain"
              />
            )}
            <div className="leading-tight">
              <Eyebrow className="mb-0">{todayLabel()}</Eyebrow>
              <h1 className="text-xl font-bold tracking-tight" style={{ ...SANS, color: INK }}>
                {greeting()}{userName ? `, ${userName}` : ""}.
              </h1>
            </div>
          </div>

          {!sesionRevisada ? (
            <div className={`${TILE} flex min-h-[260px] items-center justify-center`} style={{ background: CARD, border: `1px solid ${LINE}` }}>
              <Loader2 className="h-5 w-5 animate-spin" style={{ color: MUTED }} />
            </div>
          ) : !onboardingComplete ? (

            /* ── Aún no termina la entrevista: invitación a seguir con Todd ── */
            <div className={`${TILE} sm:p-10`} style={{ background: CARD, border: `1px solid ${LINE}` }}>
              <div className="flex items-start gap-5">
                <span className="grid h-14 w-14 shrink-0 place-items-center rounded-full text-base font-bold text-white" style={{ ...SANS, background: BNAVY }} aria-hidden>
                  T
                </span>
                <div className="min-w-0 flex-1">
                  <Eyebrow className="mb-2">Todd · tu Secretario</Eyebrow>
                  <h2 className="text-lg font-bold leading-tight tracking-tight" style={{ ...SANS, color: INK }}>
                    {completedStages.length === 0 ? "Empecemos por conocer tu empresa" : "Sigamos conociendo tu empresa"}
                  </h2>
                  <p className="mt-2.5 text-sm leading-relaxed" style={{ color: INK2, maxWidth: "40em" }}>
                    Platica conmigo unos minutos sobre tu negocio. Con eso armamos juntos tu diagnóstico y tu plan.
                    Vas a tu ritmo: puedes dejarlo y seguir cuando quieras.
                  </p>
                  {completedStages.length > 0 && (
                    <div className="mt-5 max-w-md">
                      <div className="flex gap-1">
                        {Array.from({ length: ETAPAS_TOTAL }, (_, i) => (
                          <div key={i} className="h-1.5 flex-1 rounded-full"
                            style={{ background: i < completedStages.length ? GREEN : "#E5E7EB" }} />
                        ))}
                      </div>
                      <p className="mt-2 text-xs" style={{ color: MUTED }}>
                        Llevas {completedStages.length} de {ETAPAS_TOTAL} etapas
                      </p>
                    </div>
                  )}
                  <Link
                    href="/onboarding/todd"
                    className="mt-6 inline-flex items-center gap-2 rounded-full px-5 py-3 text-[13px] font-bold tracking-wide text-white transition-colors hover:brightness-110"
                    style={{ ...SANS, background: BNAVY }}
                  >
                    {completedStages.length === 0 ? "Empezar con Todd" : "Continuar con Todd"}
                    <ArrowRight className="h-4 w-4" />
                  </Link>
                </div>
              </div>
            </div>

          ) : (
            <>
              {/* ── 1. TODD — "¿En qué te puedo ayudar hoy?" ───────── */}
              <div className={`${TILE} sm:px-12 sm:py-12`} style={{ background: CARD, border: `1px solid ${LINE}` }}>
                <div className="mx-auto max-w-2xl text-center">
                  <span className="mx-auto grid h-12 w-12 place-items-center rounded-full text-base font-bold text-white" style={{ ...SANS, background: BNAVY }} aria-hidden>
                    T
                  </span>
                  <h2 className="mt-4 text-xl font-bold tracking-tight sm:text-2xl" style={{ ...SANS, color: INK }}>
                    ¿En qué te puedo ayudar hoy?
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed" style={{ color: INK2 }}>
                    Pregúntame por tus acciones, tus acuerdos o lo que sigue en tu plan.
                  </p>

                  <form onSubmit={enviar} className="mt-6">
                    <div
                      className="flex items-center gap-2 rounded-full py-2 pl-5 pr-2 transition-shadow focus-within:shadow-md"
                      style={{ background: SOFT, border: `1px solid ${LINE}` }}
                    >
                      <label htmlFor="pregunta-todd" className="sr-only">Escríbele a Todd</label>
                      <input
                        id="pregunta-todd"
                        value={pregunta}
                        onChange={e => setPregunta(e.target.value)}
                        placeholder="Escríbele a Todd…"
                        autoComplete="off"
                        className="min-w-0 flex-1 bg-transparent py-2 text-[15px] outline-none placeholder:text-[#9AA1AD]"
                        style={{ color: INK }}
                      />
                      <button
                        type="submit"
                        disabled={!pregunta.trim()}
                        aria-label="Enviar a Todd"
                        className="grid h-10 w-10 shrink-0 place-items-center rounded-full text-white transition-opacity disabled:opacity-30"
                        style={{ background: BNAVY }}
                      >
                        <ArrowUp className="h-4 w-4" />
                      </button>
                    </div>
                  </form>

                  <div className="mt-4 flex flex-wrap justify-center gap-2">
                    {SUGERENCIAS.map(s => (
                      <button
                        key={s}
                        type="button"
                        onClick={() => preguntar(s)}
                        className="rounded-full px-3.5 py-1.5 text-[12.5px] font-medium transition-colors hover:bg-[#ECEDEF]"
                        style={{ ...SANS, color: INK2, border: `1px solid ${LINE}` }}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-12 gap-4">

                {/* ── 2. ACCIONES DE ESTE MES ─────────────────────── */}
                <div className={`${TILE} col-span-12 lg:col-span-8`} style={{ background: CARD, border: `1px solid ${LINE}` }}>
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div>
                      <Eyebrow className="mb-2">
                        Acciones de este mes{mesActual ? ` · ${mesActual.label}` : ""}
                      </Eyebrow>
                      <div className="flex flex-wrap items-center gap-2.5">
                        <h3 className="text-base font-bold leading-tight tracking-tight" style={{ ...SANS, color: INK }}>
                          {accionesMes.length > 0 ? "Tus acciones del mes" : "Sin acciones para este mes"}
                        </h3>
                        {avanzan > 0 && (
                          <span className="rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold" style={{ ...SANS, background: GREEN_BG, color: GREEN }}>
                            {avanzan === 1 ? "1 avanza" : `${avanzan} avanzan`}
                          </span>
                        )}
                      </div>
                    </div>
                    <Link
                      href="/dashboard/consejo"
                      className="shrink-0 inline-flex items-center gap-1.5 text-[12.5px] font-semibold transition-colors hover:underline"
                      style={{ ...SANS, color: BNAVY }}
                    >
                      Ver todas <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>

                  {accionesMes.length > 0 ? (
                    <ul className="mt-5 divide-y border-t" style={{ borderColor: LINE }}>
                      {accionesMes.slice(0, 6).map(t => {
                        const e = ESTADO_ACCION[t.status] ?? ESTADO_ACCION.pendiente
                        return (
                          <li key={t.id} className="flex items-start gap-3 py-3" style={{ borderColor: LINE }}>
                            <e.Icon className="mt-[2px] h-4 w-4 shrink-0" style={{ color: e.color }} />
                            <div className="min-w-0 flex-1">
                              <p className={`text-[14.5px] leading-snug ${t.status === "completada" ? "opacity-60" : ""}`} style={{ color: INK }}>
                                {t.title}
                              </p>
                              {(t.owner || t.viene_de) && (
                                <p className="mt-0.5 text-[12px]" style={{ color: MUTED }}>
                                  {[t.owner, t.viene_de ? `viene de ${t.viene_de}` : null].filter(Boolean).join(" · ")}
                                </p>
                              )}
                            </div>
                            <span className="shrink-0 pt-[1px] text-[12px] font-semibold" style={{ ...SANS, color: e.color }}>
                              {e.texto}
                            </span>
                          </li>
                        )
                      })}
                    </ul>
                  ) : (
                    <p className="mt-3 text-sm leading-relaxed" style={{ color: INK2 }}>
                      Cuando tu plan anual tenga acciones para este mes, aquí las verás con su avance.
                    </p>
                  )}
                  {accionesMes.length > 6 && (
                    <p className="mt-2 text-[12px]" style={{ color: MUTED }}>
                      y {accionesMes.length - 6} más en el Board IA
                    </p>
                  )}
                </div>

                {/* ── 3. ÚLTIMA MINUTA ────────────────────────────── */}
                <div className={`${TILE} col-span-12 lg:col-span-4 flex min-h-[220px] flex-col justify-between`} style={{ background: BNAVY, color: "#fff" }}>
                  <div>
                    <Eyebrow dark className="mb-2">Última minuta</Eyebrow>
                    {ultimaSesion ? (
                      <>
                        <h3 className="text-base font-bold leading-tight tracking-tight" style={SANS}>
                          {ultimaSesion.period_label ?? `Sesión ${ultimaSesion.period_year}`}
                        </h3>
                        <p className="mt-2 text-[13px]" style={{ color: "rgba(255,255,255,.65)" }}>
                          {STATUS_SESION[ultimaSesion.status ?? ""] ?? "Sesión"} · el acta guarda los acuerdos tal como quedaron.
                        </p>
                      </>
                    ) : (
                      <>
                        <h3 className="text-base font-bold leading-tight tracking-tight" style={SANS}>
                          Aún no hay sesiones
                        </h3>
                        <p className="mt-2 text-[13px]" style={{ color: "rgba(255,255,255,.65)" }}>
                          Cuando sesione tu Consejo, aquí estará su acta.
                        </p>
                      </>
                    )}
                  </div>
                  {ultimaSesion ? (
                    <div className="mt-6 flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={descargarMinuta}
                        disabled={downloadingActa}
                        className="inline-flex items-center gap-2 rounded-full px-4 py-2.5 text-[12px] font-bold transition-all hover:brightness-95 disabled:opacity-60"
                        style={{ ...SANS, background: "#fff", color: BNAVY }}
                      >
                        {downloadingActa ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileText className="h-3.5 w-3.5" />}
                        Descargar acta
                      </button>
                      <Link
                        href={`/dashboard/sesion/${ultimaSesion.board_session_id}`}
                        className="inline-flex items-center gap-1.5 text-[12px] font-bold transition-colors hover:text-white"
                        style={{ ...SANS, color: "rgba(255,255,255,.7)" }}
                      >
                        Abrir sesión <ArrowUpRight className="h-3.5 w-3.5" />
                      </Link>
                    </div>
                  ) : (
                    <Link
                      href="/dashboard/consejo"
                      className="mt-6 inline-flex w-fit items-center gap-2 rounded-full px-4 py-2.5 text-[12px] font-bold transition-all hover:brightness-95"
                      style={{ ...SANS, background: "#fff", color: BNAVY }}
                    >
                      Ir al Board IA <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  )}
                </div>

              </div>
            </>
          )}
        </PageShell>
      </main>
    </div>
  )
}
