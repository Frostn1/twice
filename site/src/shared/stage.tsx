import { useEffect, useRef, useState, type ReactNode } from "react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/ui/tabs"

export type View = { id: string; tab: string; title: ReactNode; side?: string; body: ReactNode; caption: ReactNode }

/** The dark window with tabs under it, laid out like Chute's. */
export function Stage({ label, views }: { label: string; views: View[] }) {
  const [on, setOn] = useState(views[0].id)
  const list = useRef<HTMLDivElement>(null)
  const [pill, setPill] = useState({ x: 0, w: 0 })
  useEffect(() => {
    const place = () => {
      const t = list.current?.querySelector<HTMLElement>('[data-state="active"]')
      if (t) setPill({ x: t.offsetLeft, w: t.offsetWidth })
    }
    place()
    document.fonts?.ready.then(place)
    window.addEventListener("resize", place)
    return () => window.removeEventListener("resize", place)
  }, [on])
  return (
    <section className="stage" aria-label={label}>
      <Tabs value={on} onValueChange={setOn} className="block">
        <div className="desk">
          <div className="win">
            {views.map((v) => (
              <TabsContent key={v.id} value={v.id} className="panel">
                <div className="pane solo">
                  <div className="ph"><b>{v.title}</b>{v.side && <span className="role">{v.side}</span>}</div>
                  {v.body}
                </div>
              </TabsContent>
            ))}
          </div>
        </div>
        <TabsList ref={list} onPointerDown={() => list.current?.setAttribute("data-mouse", "")} onKeyDown={() => list.current?.removeAttribute("data-mouse")} aria-label="Window content" className="seg h-auto rounded-none bg-transparent p-0">
          <span className="pill" aria-hidden="true" style={{ width: pill.w, transform: `translateX(${pill.x}px)` }} />
          {views.map((v) => <TabsTrigger key={v.id} value={v.id} className="segb h-auto flex-none data-[state=active]:bg-transparent group-data-[variant=default]/tabs-list:data-[state=active]:shadow-none">{v.tab}</TabsTrigger>)}
        </TabsList>
      </Tabs>
      {views.map((v) => <p key={v.id} className="cap" hidden={v.id !== on}>{v.caption}</p>)}
    </section>
  )
}
