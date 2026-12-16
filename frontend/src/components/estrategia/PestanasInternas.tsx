"use client"

// Pestañas internas (pastilla) de las páginas de "Mi Estrategia": Diagnóstico
// (Resumen/FODA/Entorno) y Estrategia (Resumen/Pilares/Indicadores/Roadmap).

export function PestanasInternas<T extends string>({
  tabs, activa, onChange, label,
}: {
  tabs: { key: T; label: string }[]
  activa: T
  onChange: (t: T) => void
  label: string
}) {
  return (
    <div role="tablist" aria-label={label} className="mb-6 inline-flex max-w-full gap-1 overflow-x-auto rounded-full p-1" style={{ background: "#E8E3D8" }}>
      {tabs.map(t => {
        const sel = activa === t.key
        return (
          <button key={t.key} type="button" role="tab" aria-selected={sel} onClick={() => onChange(t.key)}
            className="whitespace-nowrap rounded-full px-4 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--gob-navy)]"
            style={sel ? { background: "#FFFFFF", color: "#0E1626", boxShadow: "0 1px 2px rgba(14,22,38,.08)" } : { color: "#6E7686" }}>
            {t.label}
          </button>
        )
      })}
    </div>
  )
}
