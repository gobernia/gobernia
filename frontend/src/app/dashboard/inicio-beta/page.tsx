import { redirect } from "next/navigation"

// La página del Secretario ahora ES el Inicio (brief Fase II, dic 2026).
// Esta ruta se conserva solo para que los enlaces viejos sigan funcionando.
export default function InicioBetaPage() {
  redirect("/dashboard")
}
