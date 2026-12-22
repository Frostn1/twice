# Site

The source of https://creste.dev/twice.

- `public/`: the built page, served as static files under `/twice/`. It's committed, so deploying needs no build.
- `src/twice/App.tsx`: the page. `src/shared/` has the layout, colours and fonts, taken from Chute's page.
- `src/ui/`: components from 21st.dev, restyled: [Terminal](https://21st.dev/@dillionverma/components/terminal), [Tabs](https://21st.dev/@shadcn), [Animated Beam](https://21st.dev/@dillionverma/components/animated-beam). All MIT.

```sh
npm install && npm run build   # only after changing src/
npx wrangler deploy            # uploads public/ as the twice-site Worker
```

creste.dev reaches it through the `creste-paths` Worker, which sends `/twice` to `twice-site`.
