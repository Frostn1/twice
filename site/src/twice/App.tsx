import { useRef, type RefObject } from "react"
import { AnimatedBeam } from "@/ui/animated-beam"
import { AnimatedSpan, Terminal, TypingAnimation } from "@/ui/terminal"
import { Command, Copy } from "@/shared/copy"
import { Page } from "@/shared/page"
import { Stage } from "@/shared/stage"

const GH = "https://github.com/Frostn1/twice"
const RUN = "npx github:Frostn1/twice replay"
const ACC = "#ffb938"

// Chute's PR 12 and the run after its merge, from GitHub: runs 49370980764 and 49371545054.
const jobs = [["test, ubuntu", "1m 42s", "1m 52s"], ["test, windows", "2m 16s", "2m 25s"], ["test, macos", "2m 07s", "1m 54s"], ["site", "28s", "29s"]]

function Merge() {
  const box = useRef<HTMLDivElement>(null)
  const refs = [0, 1, 2, 3].map(() => [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)] as [RefObject<HTMLDivElement | null>, RefObject<HTMLDivElement | null>])
  return (
    <div className="merge" ref={box}>
      <div className="col">
        <h3>Pull request 12</h3><p className="when">all green</p>
        {jobs.map(([n, t], i) => <div className="job" key={n} ref={refs[i][0]}><i />{n}<time>{t}</time></div>)}
      </div>
      <div className="col">
        <h3>After the merge</h3><p className="when">3 min later<span className="wide">, same files</span></p>
        {jobs.map(([n, , t], i) => <div className="job again" key={n} ref={refs[i][1]}><i />{n}<time><span className="wide">skip, save </span><span className="slim">skips </span>{t}</time></div>)}
        <div className="job"><i />bench<time>runs, 2m 03s</time></div>
      </div>
      {refs.map(([a, b], i) => <AnimatedBeam key={i} containerRef={box} fromRef={a} toRef={b} pathColor="#8a8a84" pathOpacity={0.35} pathWidth={1.5}
        gradientStartColor={ACC} gradientStopColor={ACC} duration={3.2} delay={i * 0.35} repeatDelay={1.6} />)}
    </div>
  )
}

const out = (s: string) => <AnimatedSpan>{s || " "}</AnimatedSpan>
// What `twice replay` printed for Chute on Dec 22, 2026.
const replay = (
  <Terminal>
    <TypingAnimation className="cmdl" startOnView={false}>twice replay Frostn1/chute</TypingAnimation>
    {out("Reading 90 days of runs from Frostn1/chute")}
    {out("")}
    {out("Frostn1/chute ci.yml, 2026-12-06 to 2026-12-14: 42 runs, 286 minutes")}
    {out("")}
    <AnimatedSpan className="b">Would have been skipped   56 minutes, 19.7%</AnimatedSpan>
    {out("  on pull requests        0 of 107")}
    {out("  after the merge         56 of 179")}
    {out("")}
    {out("21 skips could be checked against the real result. 18 passed, 3 failed:")}
    {out("  3 failed on exactly the code that had passed, so the test is flaky")}
    {out("  or the runner had a problem")}
  </Terminal>
)
const K = ({ children }: { children: string }) => <span className="k">{children}</span>
const yaml = (
  <pre className="code" tabIndex={0}>
    <K>jobs</K>:{"\n"}  <K>twice</K>:{"\n"}    <K>runs-on</K>: ubuntu-latest{"\n"}    <K>permissions</K>: {"{ actions: read, contents: read }"}{"\n"}    <K>outputs</K>:{"\n"}      <K>web</K>: {"${{ steps.t.outputs.web }}"}{"\n"}    <K>steps</K>:{"\n"}      - <K>id</K>: t{"\n"}        <K>uses</K>: Frostn1/twice@main{"\n"}        <K>with</K>:{"\n"}          <K>dry-run</K>: true   <span className="c1"># only reports, skips nothing</span>{"\n"}          <K>jobs</K>: |{"\n"}            web: ['web/**', 'package.json']{"\n\n"}  <K>web</K>:{"\n"}    <K>needs</K>: twice{"\n"}    <K>if</K>: {"${{ !cancelled() && needs.twice.outputs.web != 'skip' }}"}
  </pre>
)

const Bar = ({ name, part, whole, pct }: { name: string; part: string; whole: string; pct: number }) => (
  <div className="bar">
    <div className="th"><h3>{name}</h3><span><b>{pct}%</b>, {part} of {whole} minutes</span></div>
    <div className="track" role="img" aria-label={`${pct}% could be skipped`}><div className="fill" style={{ width: `${pct}%` }} /></div>
  </div>
)

export const Mark = () => (
  <svg viewBox="0 0 64 64" aria-hidden="true"><circle cx="23" cy="32" r="17" fill={ACC} /><circle cx="42" cy="32" r="15" fill="none" stroke={ACC} strokeWidth="7" /></svg>
)

export default function App() {
  return (
    <Page name="twice" version="0.1.0" mark={<Mark />} license={`${GH}/blob/main/LICENSE`}
      links={[["Example", "#example"], ["Results", "#results"], ["When it skips", "#rule"], ["GitHub", GH]]}
      foot={[["GitHub", GH], ["What it can't see", `${GH}#what-it-cant-see`], ["Not tested yet", `${GH}#not-tested-yet`], ["Creste", "https://creste.dev"]]}>
      <header className="hero" id="top">
        <h1>Don't run the same CI twice</h1>
        <p className="sub">A pull request goes green, you merge it, and the same checks run again, often on the exact same files. Twice skips the jobs that already passed on them.</p>
        <Copy text={RUN} className="dl"><b aria-hidden="true" /><span className="cmdtext">{RUN}</span></Copy>
        <p className="meta">Shows what you'd save first<br />Changes nothing on GitHub</p>
      </header>

      <div id="example">
        <Stage label="Twice on a real merge" views={[
          { id: "merge", tab: "One merge", title: "Chute", side: "github.com/Frostn1/chute", body: <Merge />,
            caption: <><b>A real merge, replayed.</b> These four jobs had just passed on the same files, then ran again for 6m 40s. bench would still run, because it's allowed to fail.</> },
          { id: "replay", tab: "Your history", title: "twice replay", side: "run it inside your repo", body: replay,
            caption: <><b>Try it on your old runs first.</b> It goes through your past CI, works out what it would have skipped, and checks every skip against what really happened.</> },
          { id: "yaml", tab: "Workflow", title: "ci.yml", side: "GitHub Actions", body: yaml,
            caption: <><b>Then add it to your workflow.</b> List the files each job reads. Leave dry-run on until you trust what it reports.</> },
        ]} />
      </div>

      <section className="ev first" id="results" aria-labelledby="ev-h">
        <div>
          <h2 id="ev-h">Half of my CI after a merge was a repeat</h2>
          <p className="body">I replayed 3,669 old runs from four of my repos, 130,299 minutes in total. Twice would have skipped 22.7% of it, mostly after a merge.</p>
          <a className="lnk" href={`${GH}#replay-your-own-history-first`}>Replay your own</a>
        </div>
        <div>
          <div className="bars">
            <Bar name="After the merge" part="21,640" whole="42,419" pct={51} />
            <Bar name="On pull requests" part="7,906" whole="87,880" pct={9} />
          </div>
          <p className="check">3,435 of the skips could be checked against the real run. 24 didn't match. 20 of those failed on the exact code that had passed, so they're flaky, and the other 4 passed later on the same files.</p>
          <small>95% of the minutes come from one big repo. I corrected the file lists before measuring. This is a replay of old runs, those repos don't use Twice yet.</small>
        </div>
      </section>

      <section className="rule" id="rule" aria-labelledby="r-h">
        <h2 id="r-h">If it isn't sure, the job runs</h2>
        <div className="two">
          <div>
            <h3>It skips a job only when</h3>
            <ul>
              <li>every file the job reads is the same as in the run that passed</li>
              <li>the whole job passed, less than 7 days ago</li>
              <li>it never failed on those same files</li>
            </ul>
          </div>
          <div>
            <h3>It always runs</h3>
            <ul>
              <li>deploys, releases and anything with an environment</li>
              <li>scheduled runs, re-runs and runs you start by hand</li>
              <li>everything, if GitHub doesn't answer</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="inst" id="install" aria-labelledby="inst-h">
        <h2 id="inst-h">See what you'd save</h2>
        <p>Run this inside your repo. You need Node and the GitHub CLI, signed in.</p>
        <div className="cmds">
          <Command text={RUN} what="replay the last 90 days" />
        </div>
        <p className="next">Then add the action to your workflow. <a href={`${GH}#then-turn-it-on`}>Setup in the README</a></p>
        <p className="limits">It's early. The action has only run on Twice's own repo, and not on a pull request yet, so start with dry-run.</p>
      </section>
    </Page>
  )
}
