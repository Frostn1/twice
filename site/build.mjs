// Builds public/, which `wrangler deploy` uploads. usage: npm install && npm run build
import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import React from "react"
import { renderToString } from "react-dom/server"
import { createServer } from "vite"

const tool = "twice"
const p = { title: "Twice: skip CI jobs that already passed", desc: "The same checks run again after you merge, often on the same files. Twice skips the GitHub Actions jobs that already passed on them.",
  og: "Half of my CI after a merge was a repeat. Twice skips the jobs that already passed on the same files.", alt: "Twice: don't run the same CI twice" }
const esc = (s) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;")
process.env.NODE_ENV = "production"
execFileSync("npx", ["vite", "build", "--logLevel", "warn"], { stdio: "inherit" })
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "error" })
const { default: App } = await vite.ssrLoadModule(`/src/${tool}/App.tsx`)
const body = renderToString(React.createElement(React.StrictMode, null, React.createElement(App)))
await vite.close()
const url = `https://creste.dev/${tool}/`, out = "public"
const font = (f) => `<link rel="preload" href="/${tool}/fonts/${f}.woff2" as="font" type="font/woff2" crossorigin>`
writeFileSync(`${out}/${tool}/index.html`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.desc)}">
<meta name="theme-color" content="#f4f4f0">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${esc(p.title)}">
<meta property="og:description" content="${esc(p.og)}">
<meta property="og:image" content="${url}og.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${esc(p.alt)}">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="/${tool}/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/${tool}/favicon-32.png" type="image/png" sizes="32x32">
<link rel="apple-touch-icon" href="/${tool}/apple-touch-icon.png">
${["inter-latin-400-normal", "inter-tight-latin-600-normal", "jetbrains-mono-latin-500-normal"].map(font).join("\n")}
<link rel="stylesheet" href="/${tool}/site.css">
<script type="module" src="/${tool}/site.js"></script>
<noscript><style>.tline,.hero>*{opacity:1!important;transform:none!important}</style></noscript>
</head>
<body>
<div id="root">${body}</div>
</body>
</html>
`)
writeFileSync(`${out}/_headers`, readFileSync("static/_headers"))
writeFileSync(`${out}/_redirects`, `/ ${url} 301\n`)
mkdirSync(`${out}/${tool}/fonts`, { recursive: true })
for (const l of ["Inter", "JetBrainsMono"]) copyFileSync(`src/shared/fonts/LICENSE-${l}.txt`, `${out}/${tool}/fonts/LICENSE-${l}.txt`)
console.log(`built ${tool}`)
