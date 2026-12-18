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
 * separated as in PATH, the first that has a file wins).
 */
function mapData(): Plugin {
  const folders = [resolve(import.meta.dirname, '../../games'), ...(process.env.GAME_MAPS_DATA?.split(delimiter).filter(Boolean) ?? [])]
  const find = (path: string) =>
    folders.map((folder) => join(folder, path)).find((file, i) => file.startsWith(resolve(folders[i]) + sep) && statSync(file, { throwIfNoEntry: false })?.isFile())
  return {
    name: 'map-data',
    apply: 'serve',
    configureServer(server) {
      for (const base of ['/games', '/worlds', '/user']) {
        server.middlewares.use(base, (req, res) => {
          const file = base === '/games' ? find(decodeURIComponent((req.url ?? '').split('?')[0])) : undefined
          if (!file) return res.writeHead(404).end()
          res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' })
          createReadStream(file).pipe(res)
        })
      }
    },
  }
}

// Tauri expects a fixed dev port and handles the console itself.
export default defineConfig({
  plugins: [react(), tailwindcss(), mapData()],
  clearScreen: false,
  server: { port: 5173, strictPort: true },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
    // One page per window: the map overlay and the launcher.
    rolldownOptions: { input: { overlay: 'index.html', launcher: 'launcher.html' } },
  },
  worker: { format: 'es' },
  // Style sheets are empty in tests unless asked for: one compares the colours in it.
  test: { environment: 'node', css: { include: /index\.css/ } },
})
