// The keys that fly the 3D views (see `map/fly.ts`): in their controls' help, and once, briefly,
// the first time a 3D view is opened.

import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { useController } from '../lib/controller'
import { useTouch } from '../lib/touch'
import { Kbd } from './controls'

/** How long the keys show the first time. */
const HINT_MS = 9000
const SEEN_KEY = 'game-maps:fly-keys-seen'

/** The flying keys go by where they are on the keyboard: what's written on them there. */
const LETTERS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyE', 'KeyQ'] as const
type Letter = (typeof LETTERS)[number]
const QWERTY = Object.fromEntries(LETTERS.map((code) => [code, code.slice(3)])) as Record<Letter, string>

let layout: Promise<Record<Letter, string>> | null = null

/** The letters on this keyboard, where the system says. */
function keyboardLetters(): Promise<Record<Letter, string>> {
  const keyboard = (navigator as Navigator & { keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> } }).keyboard
  layout ??= (keyboard?.getLayoutMap?.() ?? Promise.resolve(new Map<string, string>())).then(
    (map) => Object.fromEntries(LETTERS.map((code) => [code, map.get(code)?.toUpperCase() ?? QWERTY[code]])) as Record<Letter, string>,
    () => QWERTY,
  )
  return layout
}

function useLetters(): Record<Letter, string> {
  const [letters, setLetters] = useState(QWERTY)
  useEffect(() => {
    let current = true
    void keyboardLetters().then((l) => current && setLetters(l))
    return () => {
      current = false
    }
  }, [])
  return letters
}

function Keys({ keys, children }: { keys: string[]; children: string }) {
  return (
    <span className="flex items-center gap-1 whitespace-nowrap">
      {keys.map((key) => (
        <Kbd key={key}>{key}</Kbd>
      ))}
      <span className="ml-0.5">{children}</span>
    </span>
  )
}

/** What each flying key does. `mouse`: and how to look around with the mouse. */
export function FlyKeys({ mouse = true }: { mouse?: boolean }) {
  const k = useLetters()
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <Keys keys={[k.KeyW, k.KeyA, k.KeyS, k.KeyD]}>{t('Fly')}</Keys>
      <Keys keys={[t('Space'), k.KeyE]}>{t('Up')}</Keys>
      <Keys keys={['Ctrl', k.KeyQ]}>{t('Down')}</Keys>
      <Keys keys={['Shift']}>{t('Faster')}</Keys>
      {mouse && <span className="whitespace-nowrap">{t('Right-drag to look around')}</span>}
    </span>
  )
}

/** The flying keys, the first time a 3D view is opened with a keyboard and mouse at hand. Over
 * the controls it's put in. */
export function FlyHint() {
  const touch = useTouch()
  const controller = useController((s) => s.inUse)
  const [shown, setShown] = useState(() => localStorage.getItem(SEEN_KEY) === null)
  const showing = shown && !touch && !controller
  useEffect(() => {
    if (!showing) return
    localStorage.setItem(SEEN_KEY, '1')
    const id = setTimeout(() => setShown(false), HINT_MS)
    return () => clearTimeout(id)
  }, [showing])
  if (!showing) return null
  return (
    <div
      role="status"
      className="glass surface-in pointer-events-none absolute bottom-full left-1/2 mb-2 w-max max-w-[min(92vw,640px)] -translate-x-1/2 rounded-xl px-3 py-2 text-small text-ink-dim"
    >
      <FlyKeys />
    </div>
  )
}
