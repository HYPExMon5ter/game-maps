// Keeps the message catalogs (`src/i18n/*.json`) in order: every one with the same messages,
// sorted, one to a line, so branches that add messages merge (see `.gitattributes`).
//
//   bun run messages             puts them in order and lists what isn't translated
//   bun run messages <new.json>  adds messages first: { "English": { "es": "…", "ru": "…", … } }
//
// Run it after a merge too: both branches' lines are kept, in whatever order.

import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../src/', import.meta.url))
const LANGUAGES = ['es', 'pt-BR', 'ru', 'zh-CN'] as const
/** A message on its line. Read line by line: after a merge a comma can be missing. */
const LINE = /^\s*("(?:[^"\\]|\\.)*"):\s*("(?:[^"\\]|\\.)*"),?\s*$/
/** The text in `t('…')` and `t("…")`. */
const USED = /\bt\((?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")/g

const path = (language: string) => `${SRC}i18n/${language}.json`

function read(language: string): Map<string, string> {
  const messages = new Map<string, string>()
  for (const line of readFileSync(path(language), 'utf8').split('\n')) {
    const m = LINE.exec(line)
    if (m) messages.set(JSON.parse(m[1]) as string, JSON.parse(m[2]) as string)
    else if (line.trim() && !/^\s*[{}]\s*$/.test(line)) throw new Error(`${language}.json: not a message: ${line}`)
  }
  return messages
}

function write(language: string, messages: Map<string, string>) {
  const sorted = [...messages].sort(([a], [b]) => (a < b ? -1 : 1))
  writeFileSync(path(language), `${JSON.stringify(Object.fromEntries(sorted), null, 2)}\n`)
}

/** Every message the source asks for in so many words (not those in variables). */
function used(): Set<string> {
  const found = new Set<string>()
  for (const file of readdirSync(SRC, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(file) || /\.test\.ts$|^dev[\\/]/.test(file)) continue
    for (const [, single, double] of readFileSync(SRC + file, 'utf8').matchAll(USED)) found.add((single ?? double).replace(/\\(.)/g, '$1'))
  }
  return found
}

const catalogs = new Map(LANGUAGES.map((l) => [l, read(l)]))
const [, , additions] = process.argv
if (additions) {
  const added = JSON.parse(readFileSync(additions, 'utf8')) as Record<string, Partial<Record<(typeof LANGUAGES)[number], string>>>
  for (const [message, texts] of Object.entries(added)) {
    for (const language of LANGUAGES) {
      const text = texts[language]
      if (!text) throw new Error(`"${message}" has no ${language} text`)
      catalogs.get(language)!.set(message, text)
    }
  }
}
for (const [language, messages] of catalogs) write(language, messages)

const known = new Set([...catalogs.values()].flatMap((m) => [...m.keys()]))
let missing = 0
for (const message of new Set([...known, ...used()])) {
  const without = LANGUAGES.filter((l) => !catalogs.get(l)!.has(message))
  if (!without.length) continue
  missing++
  console.log(`${JSON.stringify(message)} is missing in ${without.join(', ')}`)
}
if (missing) process.exitCode = 1
