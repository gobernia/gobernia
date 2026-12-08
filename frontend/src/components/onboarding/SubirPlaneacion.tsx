"use client"

/**
 * Subir la planeación estratégica en la entrevista con Todd.
 *
 * Aparece cuando el dueño le dice a Todd que SÍ tiene una planeación escrita. La IA la lee (puede
 * tardar hasta un minuto) y, al terminar, la entrevista sigue sola: Todd ya conoce sus objetivos y
 * metas, no pregunta lo que el documento dice y profundiza en lo que no define.
 * `compacto`: solo el enlace, para cuando Todd ya lo ofreció antes y el dueño siguió sin subirla.
 */
import { useRef, useState } from "react"
import { FileUp, Loader2 } from "lucide-react"
import { subirPlaneacion } from "@/lib/todd"

const ACEPTA = ".pdf,.docx,.xlsx,.pptx"

export default function SubirPlaneacion({
  compacto = false,
  deshabilitado = false,
  onSubida,
}: {
  compacto?: boolean
  deshabilitado?: boolean
  onSubida: (archivo: string) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [subiendo, setSubiendo] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const elegir = async (file: File | undefined) => {
    if (!file) return
    setSubiendo(true)
    setError(null)
    try {
      const r = await subirPlaneacion(file)
      onSubida(r.archivo)
    } catch (e: unknown) {
      const detail = (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail
      setError(detail ?? "No se pudo subir el documento. Intenta de nuevo.")
    } finally {
      setSubiendo(false)
      if (input.current) input.current.value = ""
    }
  }

  const campo = (
    <input ref={input} type="file" accept={ACEPTA} className="hidden"
      onChange={e => elegir(e.target.files?.[0])} />
  )

  if (subiendo) {
    return (
      <div className="flex items-start gap-2.5 rounded-xl border border-gray-100 bg-gray-50 px-4 py-3 text-sm text-gray-500">
        <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-[var(--gob-navy)]" />
        <span>Todd está leyendo tu planeación… puede tardar hasta un minuto.</span>
      </div>
    )
  }

  if (compacto) {
    return (
      <div className="space-y-1">
        {campo}
        <button type="button" disabled={deshabilitado} onClick={() => input.current?.click()}
          className="inline-flex items-center gap-1.5 text-xs text-gray-400 hover:text-[var(--gob-navy)] transition-colors disabled:opacity-50">
          <FileUp className="h-3.5 w-3.5" /> Subir mi planeación estratégica
        </button>
        {error && <p className="text-xs text-red-700">{error}</p>}
      </div>
    )
  }

  return (
    <div className="rounded-xl border border-dashed border-gray-200 px-4 py-4 space-y-2">
      {campo}
      <button type="button" disabled={deshabilitado} onClick={() => input.current?.click()}
        className="inline-flex items-center gap-2 rounded-xl bg-[var(--gob-navy)] px-4 py-2.5 text-sm font-medium text-[var(--gob-bone)] hover:bg-[var(--gob-ink)] transition-colors disabled:opacity-50">
        <FileUp className="h-4 w-4" /> Subir mi planeación estratégica
      </button>
      <p className="text-xs text-gray-400 leading-relaxed">
        PDF, Word, Excel o PowerPoint, de hasta 10 MB. Con ella, el diagnóstico y tu estrategia parten de los
        objetivos que ya tienes. Es opcional: si no la tienes a la mano, responde abajo y seguimos.
      </p>
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  )
}
