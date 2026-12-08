"use client"

/**
 * La voz del Consejo.
 *
 * No son cuatro opiniones: es UNA conclusión. Por eso lidera la pantalla con peso tipográfico
 * propio, seguida del avance contra el Roadmap, los riesgos con su semáforo y —el entregable—
 * los acuerdos: el Consejo los SUGIERE con su explicación, el dueño acepta o descarta cada uno, y
 * a los adoptados les asigna responsable aquí mismo.
 */
import { useEffect, useRef, useState } from "react"
import { motion } from "framer-motion"
import { ChevronDown } from "lucide-react"
import { getRoadmap } from "@/lib/roadmap"
import AcuerdoRow from "./AcuerdoRow"
import SugerenciaAcuerdo, { AcuerdoDescartado } from "./SugerenciaAcuerdo"
import {
  ALERT_COLOR, ALERT_LABEL, ALERT_ORDER, Acuerdo, Conclusion, EstadoPunto, decisionDe, toRiesgo,
} from "./shared"

const ESTADO_PUNTO: Record<EstadoPunto, { label: string; color: string }> = {
  cumplido:      { label: "Cumplido",      color: "#0f766e" },
  parcial:       { label: "Parcial",       color: "#b45309" },
  no_cumplido:   { label: "No cumplido",   color: "#b91c1c" },
  sin_evidencia: { label: "Sin evidencia", color: "#5a6b82" },
}

type CubicBezier = [number, number, number, number]
const EASE: CubicBezier = [0.22, 1, 0.36, 1]

/** Un texto de varios párrafos se lee como varios párrafos. */
function Parrafos({ texto, className }: { texto: string; className: string }) {
  return (
    <>
      {texto.split("\n").map(l => l.trim()).filter(Boolean).map((linea, i) => (
        <p key={i} className={className}>{linea}</p>
      ))}
    </>
  )
}

export default function ConclusionConsejo({
  conclusion,
  onAcuerdoActualizado,
}: {
  conclusion: Conclusion
  onAcuerdoActualizado: (id: string, patch: Partial<Acuerdo>) => void
}) {
  // Los pilares del Roadmap dan el color de cada chip: el acuerdo y el plan hablan igual.
  const [pilares, setPilares] = useState<string[]>([])
  const aliveRef = useRef(true)

  useEffect(() => {
    aliveRef.current = true
    getRoadmap()
      .then(r => {
        if (!aliveRef.current) return
         
        setPilares((r.pilares ?? []).map(p => p.nombre ?? ""))
      })
      .catch(() => {})
    return () => { aliveRef.current = false }
  }, [])

  const riesgos = (conclusion.riesgos ?? [])
    .map(toRiesgo)
    .filter(r => r.texto)
    .sort((a, b) => ALERT_ORDER[a.nivel] - ALERT_ORDER[b.nivel])

  const revision = conclusion.revision_puntos ?? []
  const conteo = (Object.keys(ESTADO_PUNTO) as EstadoPunto[])
    .map(e => ({ e, n: revision.filter(r => r.estado === e).length }))
    .filter(x => x.n > 0)

  const acuerdos = conclusion.acuerdos ?? []
  const pendientes  = acuerdos.filter(a => decisionDe(a) === "pendiente")
  const adoptados   = acuerdos.filter(a => decisionDe(a) === "aceptado")
  const descartados = acuerdos.filter(a => decisionDe(a) === "descartado")
  const sinDueno = adoptados.filter(a => !(a.responsable_nombre ?? "").trim()).length
  const [verDescartados, setVerDescartados] = useState(false)
  // Aceptar, descartar o reconsiderar devuelve el acuerdo completo: reemplaza al de la lista.
  const onDecidido = (a: Acuerdo) => onAcuerdoActualizado(a.id, a)

  return (
    <motion.section
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.45, ease: EASE }}
      className="space-y-10"
    >
      {/* ── La conclusión: la pieza principal de la pantalla ── */}
      <div className="border-t-2 border-[var(--gob-navy)] pt-6">
        <p className="text-[10px] font-medium tracking-[0.18em] uppercase text-[var(--gob-navy)]">
          La conclusión del Consejo
        </p>
        <div className="mt-4 space-y-3 max-w-[72ch]">
          <Parrafos
            texto={conclusion.conclusion || "El Consejo no emitió conclusión en esta sesión."}
            className="text-base leading-relaxed text-[var(--gob-ink)]"
          />
        </div>
      </div>

      {/* ── Revisión del orden del día: punto por punto, qué se hizo y qué no ── */}
      {revision.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-base font-semibold tracking-tight text-[var(--gob-ink)]">
              Revisión del orden del día
            </h3>
            <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
              {conteo.map(({ e, n }) => (
                <span key={e} className="font-medium" style={{ color: ESTADO_PUNTO[e].color }}>
                  {n} {ESTADO_PUNTO[e].label.toLowerCase()}
                </span>
              ))}
            </p>
          </div>
          <ul className="divide-y divide-[var(--gob-rule)] rounded-2xl border border-[var(--gob-rule)] bg-white">
            {revision.map((r, i) => {
              const est = ESTADO_PUNTO[r.estado] ?? ESTADO_PUNTO.sin_evidencia
              return (
                <li key={i} className="px-5 py-4 space-y-1.5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-sm font-semibold leading-snug text-[var(--gob-ink)] max-w-[60ch]">{r.punto}</p>
                    <span className="shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold"
                      style={{ color: est.color, backgroundColor: `${est.color}14`, border: `1px solid ${est.color}33` }}>
                      {est.label}
                    </span>
                  </div>
                  {r.lectura && <p className="text-sm leading-relaxed text-[var(--gob-charcoal)] max-w-[70ch]">{r.lectura}</p>}
                  {r.decision && (
                    <p className="text-xs leading-relaxed text-[var(--gob-muted)] max-w-[70ch]">
                      <span className="font-semibold text-[var(--gob-navy)]">El Consejo: </span>{r.decision}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
        </div>
      )}

      {/* ── Avance del Roadmap ── */}
      {conclusion.avance_roadmap && (
        <div className="rounded-2xl bg-[var(--gob-paper)] border border-[var(--gob-rule)] p-6 sm:p-7">
          <p className="text-[10px] font-medium tracking-[0.18em] uppercase text-[var(--gob-muted)]">
            Avance del Roadmap
          </p>
          <div className="mt-3 space-y-3 max-w-[70ch]">
            <Parrafos
              texto={conclusion.avance_roadmap}
              className="text-sm leading-relaxed text-[var(--gob-charcoal)]"
            />
          </div>
        </div>
      )}

      {/* ── Riesgos ── */}
      {riesgos.length > 0 && (
        <div className="space-y-3">
          <p className="text-[10px] font-medium tracking-[0.18em] uppercase text-[var(--gob-muted)]">
            Riesgos que el Consejo pone sobre la mesa
          </p>
          <ul className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {riesgos.map((r, i) => (
              <li
                key={i}
                className="border-l-2 rounded-r-lg bg-white pl-4 pr-4 py-3"
                style={{ borderLeftColor: ALERT_COLOR[r.nivel] }}
              >
                <span className="sr-only">{ALERT_LABEL[r.nivel]}: </span>
                <p
                  className="text-sm font-medium leading-relaxed"
                  style={{ color: ALERT_COLOR[r.nivel] }}
                >
                  {r.texto}
                </p>
                {r.fuente && (
                  <p className="mt-1 text-[10px] italic text-[var(--gob-stone)]">
                    Fuente: {r.fuente}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* ── Los acuerdos sugeridos: el Consejo propone, el dueño decide ── */}
      {pendientes.length > 0 && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold tracking-tight text-[var(--gob-ink)]">
                Acuerdos sugeridos por el Consejo
              </h3>
              <p className="mt-1 text-xs text-[var(--gob-muted)] max-w-[60ch] leading-relaxed">
                El Consejo los propone a partir del análisis del periodo. Tú decides cuáles adoptar: solo los
                que aceptes se vuelven acuerdos de la empresa.
              </p>
            </div>
            <span className="text-[11px] font-medium px-2.5 py-1 rounded-md"
              style={{ color: "#1d4ed8", backgroundColor: "#1d4ed814" }}>
              {pendientes.length === 1 ? "1 por decidir" : `${pendientes.length} por decidir`}
            </span>
          </div>
          <ul className="rounded-2xl border border-[var(--gob-rule)] bg-white px-6 py-5">
            {pendientes.map(a => (
              <SugerenciaAcuerdo key={a.id} acuerdo={a} pilaresDelRoadmap={pilares} onDecidido={onDecidido} />
            ))}
          </ul>
        </div>
      )}

      {/* ── Los acuerdos adoptados: el entregable de la sesión ── */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold tracking-tight text-[var(--gob-ink)]">
              Acuerdos adoptados
            </h3>
            <p className="mt-1 text-xs text-[var(--gob-muted)] max-w-[60ch] leading-relaxed">
              Lo que la empresa se compromete a hacer, y a qué prioridad estratégica del Roadmap sirve. Ponle
              nombre y fecha a cada acuerdo: sin dueño, no se ejecuta.
            </p>
          </div>
          {sinDueno > 0 && (
            <span
              className="text-[11px] font-medium px-2.5 py-1 rounded-md"
              style={{ color: "#b45309", backgroundColor: "#b4530914" }}
            >
              {sinDueno === 1
                ? "1 acuerdo sin responsable"
                : `${sinDueno} acuerdos sin responsable`}
            </span>
          )}
        </div>

        {adoptados.length > 0 ? (
          <ul className="rounded-2xl border border-[var(--gob-rule)] px-6 py-5">
            {adoptados.map(a => (
              <AcuerdoRow
                key={a.id}
                acuerdo={a}
                pilaresDelRoadmap={pilares}
                onActualizado={onAcuerdoActualizado}
              />
            ))}
          </ul>
        ) : (
          <p className="rounded-2xl border border-dashed border-[var(--gob-rule)] px-6 py-8 text-center text-xs italic text-[var(--gob-stone)]">
            {acuerdos.length === 0
              ? "El Consejo no dejó acuerdos en esta sesión."
              : pendientes.length > 0
                ? "Todavía no aceptas ninguna sugerencia del Consejo."
                : "No aceptaste ninguna sugerencia del Consejo en esta sesión."}
          </p>
        )}

        {descartados.length > 0 && (
          <div>
            <button type="button" onClick={() => setVerDescartados(v => !v)} aria-expanded={verDescartados}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--gob-stone)] hover:text-[var(--gob-charcoal)] transition-colors">
              {descartados.length === 1 ? "1 sugerencia descartada" : `${descartados.length} sugerencias descartadas`}
              <ChevronDown className={`h-3 w-3 transition-transform ${verDescartados ? "rotate-180" : ""}`} />
            </button>
            {verDescartados && (
              <ul className="mt-2 divide-y divide-[var(--gob-rule)] rounded-xl border border-[var(--gob-rule)] px-4">
                {descartados.map(a => <AcuerdoDescartado key={a.id} acuerdo={a} onDecidido={onDecidido} />)}
              </ul>
            )}
          </div>
        )}
      </div>
    </motion.section>
  )
}
