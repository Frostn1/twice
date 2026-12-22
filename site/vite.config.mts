import { fileURLToPath } from "node:url"
import react from "@vitejs/plugin-react"
import tailwind from "@tailwindcss/vite"
import { defineConfig } from "vite"

const tool = "twice"
export default defineConfig({
  base: `/${tool}/`,
  plugins: [react(), tailwind()],
  publicDir: `static/${tool}`,
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: { outDir: `public/${tool}`, emptyOutDir: true, assetsInlineLimit: 0,
    rollupOptions: { input: `src/${tool}/main.tsx`, output: { entryFileNames: "site.js", chunkFileNames: "[name].js", assetFileNames: (a) => /woff2$/.test(a.names?.[0] ?? "") ? "fonts/[name][extname]" : "site[extname]" } } },
})
