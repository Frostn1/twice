import { useRef, useState, type ReactNode } from "react"

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true } catch { return false }
}

/** A button that copies a command. `children` is what it shows until it's pressed. */
export function Copy({ text, className, children }: { text: string; className: string; children: ReactNode }) {
  const [state, setState] = useState<"" | "Copied" | "Press Ctrl+C">("")
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  return (
    <button type="button" className={`copy ${className} ${state ? "copied" : ""}`} aria-label={`Copy the command ${text}`}
      onClick={async () => {
        setState((await copyText(text)) ? "Copied" : "Press Ctrl+C")
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setState(""), 1600)
      }}>
      {children}
      <span className="done" aria-live="polite">{state}</span>
    </button>
  )
}

export const Command = ({ text, what }: { text: string; what: string }) => (
  <Copy text={text} className="c"><code>{text}</code><span className="what">{what}</span></Copy>
)
