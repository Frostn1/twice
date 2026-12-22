import { StrictMode, type ReactNode } from "react"
import { hydrateRoot } from "react-dom/client"

export function mount(app: ReactNode) {
  if (!matchMedia("(prefers-reduced-motion: reduce)").matches) document.documentElement.classList.add("anim")
  hydrateRoot(document.getElementById("root")!, <StrictMode>{app}</StrictMode>)
  // dots and bars fill in when they scroll into view
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (!e.isIntersecting) return
    e.target.querySelectorAll<HTMLElement>(".run").forEach((dot, i) => { dot.style.transitionDelay = `${i * 22}ms` })
    e.target.classList.add("in"); io.unobserve(e.target)
  }), { threshold: 0.4 })
  document.querySelectorAll(".runs,.track").forEach((el) => io.observe(el))
}
