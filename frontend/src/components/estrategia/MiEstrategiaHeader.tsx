"use client"

// Encabezado de "Mi Estrategia" (brief Fase II): una sola sección del menú que junta
// Diagnóstico, Estrategia a 3 años y Plan anual. Cada página conserva su ruta; este
// encabezado (sticky) muestra el título de la página y las tres pestañas para moverse
// entre ellas.

import type { ReactNode } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { PageShell, RESERVA_AYUDA } from "@/components/ui/PageShell"

const PESTANAS = [
  { href: "/dashboard/diagnostico", label: "Diagnóstico" },
  { href: "/dashboard/roadmap-beta", label: "Estrategia a 3 años" },
  { href: "/dashboard/plan-anual", label: "Plan anual" },
]

/** Rutas que pertenecen a "Mi Estrategia" (el menú las marca como activas). */
export const RUTAS_MI_ESTRATEGIA = PESTANAS.map(p => p.href)

export function MiEstrategiaHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  const pathname = usePathname()
  return (
    <div className="sticky top-0 z-20 border-b border-gray-100 bg-white/90 backdrop-blur-md">
      <PageShell className={`pt-3.5 ${RESERVA_AYUDA}`}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-[10px] font-medium uppercase tracking-widest text-gray-400">Mi Estrategia</p>
            <h1 className="titulo-pagina truncate text-lg font-bold tracking-tight sm:text-xl">{title}</h1>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
        <nav aria-label="Secciones de Mi Estrategia" className="-mb-px mt-2 flex gap-6 overflow-x-auto">
          {PESTANAS.map(p => {
            const activa = pathname.startsWith(p.href)
            return (
              <Link
                key={p.href}
                href={p.href}
                aria-current={activa ? "page" : undefined}
                className={`whitespace-nowrap border-b-2 pb-2.5 pt-1 text-[13.5px] font-medium transition-colors ${
                  activa ? "border-[#152742] text-[#152742]" : "border-transparent text-gray-500 hover:text-[#152742]"
                }`}
              >
                {p.label}
              </Link>
            )
          })}
        </nav>
      </PageShell>
    </div>
  )
}
