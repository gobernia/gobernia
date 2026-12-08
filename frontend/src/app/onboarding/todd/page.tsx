"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { motion, AnimatePresence } from "framer-motion"
import { ArrowRight, ArrowLeft, Loader2, Pencil, X, Check, Clock, FileCheck } from "lucide-react"
import {
  ToddMessage, ToddTurn, ToddEnVivo, QAPair, TODD_AREAS,
  getToddSession, sendToddAnswerEnVivo, editToddAnswer, closeTodd, buildQAPairs,
} from "@/lib/todd"
import GoberniaLogo from "@/components/ui/GoberniaLogo"
import SubirPlaneacion from "@/components/onboarding/SubirPlaneacion"

const AREA_LABEL: Record<string, string> = {
  estrategia: "Estrategia", comercial: "Comercial", operativo: "Operativo",
  rh: "RH", financiero: "Financiero", legal: "Legal", familiar: "Familiar",
}

export default function ToddFormPage() {
  const router = useRouter()
  const [messages, setMessages] = useState<ToddMessage[]>([])
  const [turn, setTurn] = useState<ToddTurn | null>(null)
  const [areas, setAreas] = useState<string[]>([])
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  // El siguiente turno mientras Todd lo escribe: la pregunta se ve antes de que termine de
  // guardar el expediente. `turnoN` cambia con cada respuesta (anima la pregunta nueva una vez).
  const [vivo, setVivo] = useState<ToddEnVivo | null>(null)
  const [turnoN, setTurnoN] = useState(0)
  const [closing, setClosing] = useState(false)
  const [editing, setEditing] = useState(false)
  const [editPair, setEditPair] = useState<QAPair | null>(null)
  const [editText, setEditText] = useState("")
  // La planeación estratégica que ya subió (nombre del archivo), si la subió.
  const [planArchivo, setPlanArchivo] = useState<string | null>(null)
  const started = useRef(false)

  useEffect(() => {
    if (started.current) return
    started.current = true
    getToddSession()
      .then(async sess => {
        if (sess && sess.messages.length > 0) {
          setMessages(sess.messages); setAreas(sess.areas_cubiertas)
          setPlanArchivo(sess.planeacion_archivo ?? null)
          const last = sess.messages[sess.messages.length - 1]
          setTurn({ message: last.text, options: last.options,
            input: last.options ? "single_choice" : "text", done: sess.done,
            areas_cubiertas: sess.areas_cubiertas, subir_planeacion: last.subir_planeacion })
        } else {
          setBusy(true); setVivo({ message: "" })
          try {
            const t = await sendToddAnswerEnVivo(null, setVivo)
            setTurn(t); setAreas(t.areas_cubiertas)
            setMessages([{ role: "todd", text: t.message, options: t.options }])
          } finally { setVivo(null); setBusy(false) }
        }
      })
      .catch(() => {})
  }, [])

  const applyTurn = (t: ToddTurn, userMsg?: string) => {
    setTurn(t); setAreas(t.areas_cubiertas)
    setMessages(prev => {
      const next = [...prev]
      if (userMsg) next.push({ role: "user", text: userMsg, options: null })
      next.push({ role: "todd", text: t.message, options: t.options, subir_planeacion: t.subir_planeacion })
      return next
    })
  }

  const answer = async (value: string) => {
    const min = turn?.expects_detail ? 15 : 1
    if (value.trim().length < min || busy) return
    setBusy(true); setText(""); setTurnoN(n => n + 1); setVivo({ message: "" })
    try {
      const t = await sendToddAnswerEnVivo(value, setVivo)
      applyTurn(t, value)
    } catch {
      setText(value) // deja el paso actual, sin perder lo que escribió
    } finally { setVivo(null); setBusy(false) }
  }

  // La planeación ya se leyó: Todd sigue la entrevista con ella.
  const alSubirPlan = (archivo: string) => {
    setPlanArchivo(archivo)
    void answer(`Ya subí mi planeación estratégica («${archivo}»).`)
  }

  const finish = async () => {
    setClosing(true)
    try { await closeTodd(); router.push("/dashboard/diagnostico") }
    catch { setClosing(false) }
  }

  const openEdit = (p: QAPair) => { setEditPair(p); setEditText(p.answer) }

  const submitEdit = async () => {
    if (!editPair || !editText.trim() || busy) return
    setBusy(true)
    try {
      const t = await editToddAnswer(editPair.msgIndex, editText)
      const sess = await getToddSession()
      if (sess) {
        setMessages(sess.messages); setAreas(sess.areas_cubiertas)
        const last = sess.messages[sess.messages.length - 1]
        setTurn({ message: last.text, options: last.options,
          input: last.options ? "single_choice" : "text", done: sess.done,
          areas_cubiertas: sess.areas_cubiertas, subir_planeacion: last.subir_planeacion })
      } else {
        setTurn(t); setAreas(t.areas_cubiertas)
      }
      setEditPair(null); setEditing(false)
    } catch {
      /* mantiene el panel */
    } finally { setBusy(false) }
  }

  const pairs = buildQAPairs(messages)
  // Lo que se muestra: el turno en vivo (mientras Todd escribe) o el último turno guardado.
  const vista: ToddTurn | null = vivo
    ? { message: vivo.message, options: vivo.options ?? null, input: vivo.input ?? "text", done: false, areas_cubiertas: areas }
    : turn
  // Todd aún escribe la pregunta: todavía no se sabe si pide opciones o texto.
  const escribiendo = !!vivo && !vivo.input
  // El botón de la planeación: grande en el turno en que Todd la pide; después, un enlace discreto
  // por si el dueño siguió sin subirla y luego la encuentra.
  const puedeSubirPlan = !vivo && !!turn && !turn.done && !planArchivo
  const pidePlanAhora = puedeSubirPlan && !!turn?.subir_planeacion
  const yaPidioPlan = puedeSubirPlan && !pidePlanAhora && messages.some(m => m.role === "todd" && m.subir_planeacion)

  return (
    <div className="min-h-dvh bg-white text-black flex flex-col">
      <header className="border-b border-gray-100 px-5 py-4">
        <div className="max-w-2xl mx-auto space-y-3">
          <div className="flex items-center justify-between gap-4">
            <span className="flex items-center gap-2">
              <GoberniaLogo size={15} />
              <span className="text-gray-200">·</span>
              <span className="text-xs font-semibold tracking-widest text-gray-500 uppercase">Todd</span>
            </span>
            <div className="hidden sm:flex flex-wrap gap-1.5 justify-end">
              {TODD_AREAS.map(a => (
                <span key={a}
                  className={`text-[10px] px-2 py-0.5 rounded-full border ${
                    areas.includes(a)
                      ? "bg-[var(--gob-navy)] text-[var(--gob-bone)] border-[var(--gob-navy)]"
                      : "text-gray-400 border-gray-200"
                  }`}>
                  {AREA_LABEL[a]}
                </span>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <div className="h-1 bg-gray-100 rounded-full overflow-hidden">
              <div className="h-full bg-[var(--gob-navy)] rounded-full transition-all duration-500"
                style={{ width: `${Math.round((areas.length / TODD_AREAS.length) * 100)}%` }} />
            </div>
            <p className="text-[10px] text-gray-400 flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className="font-medium text-gray-500">{areas.length} de {TODD_AREAS.length} áreas</span>
              <span className="text-gray-200">·</span>
              <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> ~5-10 min</span>
              <span className="text-gray-200">·</span>
              <span>tu progreso se guarda solo</span>
            </p>
          </div>
        </div>
      </header>

      <main className="flex-1 flex items-center justify-center px-4 py-10">
        <div className="w-full max-w-xl">
          {editing ? (
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-lg font-bold">¿En qué te equivocaste?</h2>
                <button onClick={() => { setEditing(false); setEditPair(null) }}
                  className="text-gray-400 hover:text-black"><X className="h-4 w-4" /></button>
              </div>
              {!editPair ? (
                <ul className="space-y-2">
                  {pairs.map(p => (
                    <li key={p.msgIndex}>
                      <button onClick={() => openEdit(p)}
                        className="w-full text-left border border-gray-100 rounded-xl p-3 hover:border-[var(--gob-navy)] transition-colors">
                        <p className="text-xs text-gray-400">{p.question}</p>
                        <p className="text-sm text-black flex items-center justify-between gap-2">
                          {p.answer} <Pencil className="h-3.5 w-3.5 text-gray-300 shrink-0" />
                        </p>
                      </button>
                    </li>
                  ))}
                  {pairs.length === 0 && <p className="text-sm text-gray-400">Aún no hay respuestas.</p>}
                </ul>
              ) : (
                <div className="space-y-3">
                  <p className="text-xs text-gray-400">{editPair.question}</p>
                  {editPair.options && editPair.options.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {editPair.options.map(o => (
                        <button key={o} onClick={() => setEditText(o)}
                          className={`text-sm border rounded-full px-3 py-1.5 ${
                            editText === o ? "border-[var(--gob-navy)] bg-[var(--gob-navy)] text-[var(--gob-bone)]"
                            : "border-gray-200"}`}>
                          {o}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <input value={editText} onChange={e => setEditText(e.target.value)}
                      className="w-full h-11 rounded-xl border-2 border-gray-100 px-4 text-sm focus:border-black focus:outline-none" />
                  )}
                  <div className="flex gap-2">
                    <button onClick={() => setEditPair(null)}
                      className="flex-1 text-sm text-gray-500">Cancelar</button>
                    <button onClick={submitEdit} disabled={busy || !editText.trim()}
                      className="flex-[2] inline-flex items-center justify-center gap-2 bg-[var(--gob-navy)] text-[var(--gob-bone)] text-sm font-medium py-2.5 rounded-xl disabled:opacity-50">
                      {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />} Guardar
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div key={turnoN}
                initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }}
                transition={{ duration: 0.25 }} className="space-y-6">
                <div className="flex items-start gap-3">
                  <div className="w-9 h-9 rounded-full bg-[var(--gob-navy)] text-[var(--gob-bone)] flex items-center justify-center text-sm font-bold shrink-0">T</div>
                  <div>
                    <p className="text-xs font-medium text-gray-400">Todd</p>
                    <h2 className="text-lg font-bold text-black leading-snug">
                      {vista?.message || (vivo && <span className="text-gray-300 font-medium">Todd está pensando<span className="animate-pulse">…</span></span>)}
                      {escribiendo && vivo?.message && <span className="ml-1 inline-block h-5 w-[2px] translate-y-1 bg-gray-300 animate-pulse" />}
                    </h2>
                  </div>
                </div>

                {pidePlanAhora && <SubirPlaneacion deshabilitado={busy} onSubida={alSubirPlan} />}

                {vista && !vista.done && !escribiendo && (
                  vista.options && vista.options.length > 0 ? (
                    busy && !vivo ? (
                      <div className="flex items-center gap-2 text-sm text-gray-400">
                        <Loader2 className="h-4 w-4 animate-spin" /> Procesando tu respuesta…
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-2">
                        {vista.options.map(o => (
                          <button key={o} disabled={busy} onClick={() => answer(o)}
                            className="text-sm border border-gray-200 rounded-xl px-4 py-2.5 hover:border-[var(--gob-navy)] hover:bg-gray-50 transition-colors disabled:opacity-50">
                            {o}
                          </button>
                        ))}
                      </div>
                    )
                  ) : (
                    <form onSubmit={e => { e.preventDefault(); answer(text) }} className="space-y-3">
                      <textarea value={text} onChange={e => setText(e.target.value)} disabled={busy && !vivo}
                        rows={vista?.expects_detail ? 4 : 3} placeholder="Tu respuesta…"
                        className="w-full rounded-xl border-2 border-gray-100 px-4 py-3 text-sm focus:border-black focus:outline-none resize-none" />
                      {vista?.expects_detail && (
                        <p className="text-xs text-gray-400 leading-relaxed">
                          💡 Sé específico: da contexto, números o un ejemplo. Entre más detalle, mejor tu diagnóstico.
                        </p>
                      )}
                      <button type="submit" disabled={busy || text.trim().length < (vista?.expects_detail ? 15 : 1)}
                        className="w-full inline-flex items-center justify-center gap-2 bg-[var(--gob-navy)] text-[var(--gob-bone)] text-sm font-medium py-3 rounded-xl disabled:opacity-40">
                        {busy ? <><Loader2 className="h-4 w-4 animate-spin" />{vivo && " Un momento…"}</> : <>Continuar <ArrowRight className="h-4 w-4" /></>}
                      </button>
                    </form>
                  )
                )}

                {turn?.done && !vivo && (
                  <button onClick={finish} disabled={closing}
                    className="w-full inline-flex items-center justify-center gap-2 bg-[var(--gob-navy)] text-[var(--gob-bone)] text-sm font-medium py-3 rounded-xl disabled:opacity-50">
                    {closing ? <><Loader2 className="h-4 w-4 animate-spin" /> Preparando tu diagnóstico…</> : "Finalizar y ver mi diagnóstico"}
                  </button>
                )}

                {yaPidioPlan && <SubirPlaneacion compacto deshabilitado={busy} onSubida={alSubirPlan} />}
                {planArchivo && (
                  <p className="flex items-center gap-1.5 text-xs text-gray-400">
                    <FileCheck className="h-3.5 w-3.5 shrink-0 text-[var(--gob-navy)]" />
                    Todd ya tiene tu planeación estratégica: {planArchivo}
                  </p>
                )}

                {pairs.length > 0 && (
                  <button onClick={() => setEditing(true)}
                    className="inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-[var(--gob-navy)] transition-colors">
                    <ArrowLeft className="h-3.5 w-3.5" /> Atrás · corregir una respuesta
                  </button>
                )}
              </motion.div>
            </AnimatePresence>
          )}
        </div>
      </main>
    </div>
  )
}
