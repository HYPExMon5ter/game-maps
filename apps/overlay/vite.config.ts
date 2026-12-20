/// <reference types="vitest/config" />
import { createReadStream, statSync } from 'node:fs'
import { delimiter, extname, join, resolve, sep } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'

const TYPES: Record<string, string> = { '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' }

/**
 * Map data for the app in a browser (see `src/dev/fixture.ts`), as its `gamemaps://` protocol
 * serves it: from the repository, and what isn't there from `GAME_MAPS_DATA` (`games` folders,
 * separated as in PATH, the first that has a file wins). Maps of generated worlds come from
 * `GAME_MAPS_WORLDS`, a folder laid out as the app's own `worlds` (`<game>/<world>/…`).
 *
 * A game's guide data (`<game>/guide/`) comes from `src/dev/guide` where no folder has any: a
 * small made-up guide, whose item pictures are the map pack's item icons.
 */
function mapData(): Plugin {
  const data = [resolve(import.meta.dirname, '../../games'), ...(process.env.GAME_MAPS_DATA?.split(delimiter).filter(Boolean) ?? [])]
  const folders = [...data, resolve(import.meta.dirname, 'src/dev/guide')]
  const worlds = process.env.GAME_MAPS_WORLDS ? [process.env.GAME_MAPS_WORLDS] : []
  const find = (path: string, from: string[]) =>
    from.map((folder) => join(folder, path)).find((file, i) => file.startsWith(resolve(from[i]) + sep) && statSync(file, { throwIfNoEntry: false })?.isFile())
  const served: Record<string, string[]> = { '/games': folders, '/worlds': worlds, '/user': [] }
  return {
    name: 'map-data',
    apply: 'serve',
    configureServer(server) {
      for (const [base, from] of Object.entries(served)) {
        server.middlewares.use(base, (req, res) => {
          const path = decodeURIComponent((req.url ?? '').split('?')[0])
          const icon = base === '/games' ? /^\/([\w-]+)\/guide\/images\/items\/GEAR_(\w+)\.webp$/.exec(path) : null
          const file = find(path, from) ?? (icon ? find(`/${icon[1]}/icons/game/item-${icon[2]}.png`, data) : undefined)
          if (!file) return res.writeHead(404).end()
          res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
          createReadStream(file).pipe(res)
        })
      }
    },
  }
}

/**
 * Vitest keeps transformed files between runs, and with them the files an `import.meta.glob`
 * found: a game added since went unchecked by `packData.test.ts`. Files that glob are
 * transformed afresh every run.
 */
function freshGlobs(): Plugin {
  return {
    name: 'fresh-globs',
    configureVitest({ defineCacheKeyGenerator }) {
      defineCacheKeyGenerator(({ sourceCode }) => (sourceCode.includes('import.meta.glob') ? false : undefined))
    },
  }
}

// Tauri expects a fixed dev port and handles the console itself.
export default defineConfig({
  plugins: [react(), tailwindcss(), mapData(), freshGlobs()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    // One page per window: the map overlay and the launcher.
    rolldownOptions: { input: { overlay: 'index.html', launcher: 'launcher.html' } },
  },
  worker: { format: 'es' },
  // Style sheets are empty in tests unless asked for: tests read the colours in
  // index.css and what each game's look sheet loads.
  test: { environment: 'node', css: { include: /(index|look)\.css/ } },
})
