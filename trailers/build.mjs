// Build an isolated entry in place of main.tsx, without touching the app checkout.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { createRequire } from 'node:module'

const here = fileURLToPath(new URL('.',import.meta.url))
const app = resolve(here,'../apps/overlay')
process.chdir(app)
const req = createRequire(resolve(app,'package.json'))
const {build} = req('vite')
const react = req('@vitejs/plugin-react').default
const tailwind = req('@tailwindcss/vite').default
await build({root:app, configFile:false, logLevel:'warn',
 plugins:[{
   name:'recording-entry',enforce:'pre',
   load(id) { if (id.replaceAll('\\','/').endsWith('/src/main.tsx')) return readFileSync(resolve(here,'stage.tsx'),'utf8') }
 },react(),tailwind()],
 build:{target:'es2022',outDir:resolve(here,'work/stage'),chunkSizeWarningLimit:3000},
 worker:{format:'es'}
})
