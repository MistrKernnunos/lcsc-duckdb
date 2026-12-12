import { useState, useRef, useEffect, type ReactNode } from 'react'
import { Check, Copy, X } from 'lucide-react'
export function CopyButton({ value, label, onCopy }: { value: string; label: string; onCopy?: () => void }) {
  const [status, set] = useState('')
  useEffect(() => {
    if (status) {
      const id = setTimeout(() => set(''), 2200)
      return () => clearTimeout(id)
    }
  }, [status])
  return (
    <button
      type="button"
      className="copy"
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value)
          set('Copied')
          onCopy?.()
        } catch {
          set('Copy failed')
        }
      }}
    >
      {status === 'Copied' ? <Check /> : <Copy />}
      {status || label}
    </button>
  )
}
export function Dialog({
  title,
  children,
  close,
  kind = '',
}: {
  title: string
  children: ReactNode
  close: () => void
  kind?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={kind}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="inside">
        <div className="bar dialoghead">
          <h2>{title}</h2>
          <button aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function Options({ items }: { items: Record<string, string> }) {
  return Object.entries(items).map(([v, label]) => (
    <option key={v} value={v}>
      {label}
    </option>
  ))
}
