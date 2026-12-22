import type { ReactNode } from "react"

export type Link = [label: string, href: string]
export function Page({ name, mark, links, foot, version, license, children }:
  { name: string; mark: ReactNode; links: Link[]; foot: Link[]; version: string; license: string; children: ReactNode }) {
  return (
    <>
      <a className="skip" href="#main">Skip to content</a>
      <div className="navwrap">
        <nav className="nav" aria-label="Main">
          <a className="brand" href="#top" aria-label={`${name}, top of page`}>{mark}{name}</a>
          <div className="nl">{links.map(([l, h]) => <a key={l} href={h}>{l}</a>)}</div>
          <a className="nb" href="#install">Get started</a>
        </nav>
      </div>
      <main id="main">{children}</main>
      <footer>
        <div>
          <span>{name} {version}, <a href={license}>MIT licensed</a></span>
          <nav aria-label="Footer">{foot.map(([l, h]) => <a key={l} href={h}>{l}</a>)}</nav>
        </div>
      </footer>
    </>
  )
}

export function Runs({ n, kind, label }: { n: number; kind: "ok" | "miss"; label: string }) {
  return <ol className="runs many" aria-label={label}>{Array.from({ length: n }, (_, i) => <li key={i} className={`run ${kind}`} />)}</ol>
}
