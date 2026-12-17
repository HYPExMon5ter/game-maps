// What the controller does right now, along the bottom of the map, and its cursor. Both only
// while it was used last (see `useControllerInput`, which does what these say).

import { useEffect, useSyncExternalStore, type ReactNode } from 'react'
import { t } from '../i18n'
import { useController, type ControllerKey } from '../lib/controller'
import { focusedControl } from '../lib/focusNav'
import { isTextField, useTyping } from '../lib/typing'
import { hover, stopHover } from '../map/mapCursor'

function subscribeFocus(changed: () => void) {
  document.addEventListener('focusin', changed)
  document.addEventListener('focusout', changed)
  return () => {
    document.removeEventListener('focusin', changed)
    document.removeEventListener('focusout', changed)
  }
}

/**
 * The Xbox names, which Steam and most games show for any controller. Steam Decks have them too.
 * The face buttons keep their own colours; the rest are in the theme's, to read on any paper.
 */
const KEYS: Record<ControllerKey, { text: string; className: string }> = {
  a: { text: 'A', className: 'bg-[#3f9b4b] rounded-full text-white' },
  b: { text: 'B', className: 'bg-[#c43c3c] rounded-full text-white' },
  x: { text: 'X', className: 'bg-[#2f74c8] rounded-full text-white' },
  y: { text: 'Y', className: 'bg-[#b98a1d] rounded-full text-white' },
  lb: { text: 'LB', className: 'bg-raised rounded-md text-ink' },
  rb: { text: 'RB', className: 'bg-raised rounded-md text-ink' },
  start: { text: '☰', className: 'bg-raised rounded-full text-ink' },
  view: { text: '⧉', className: 'bg-raised rounded-full text-ink' },
  left: { text: 'L', className: 'rounded-full border-2 border-ink/60 text-ink' },
  right: { text: 'R', className: 'rounded-full border-2 border-ink/60 text-ink' },
  triggers: { text: 'LT RT', className: 'bg-raised rounded-md text-ink' },
  dpad: { text: '✚', className: 'bg-raised rounded-md text-ink' },
}

function ControllerKeyCap({ of }: { of: ControllerKey }) {
  const { text, className } = KEYS[of]
  return <kbd className={`grid h-5 min-w-5 place-items-center px-1 font-sans text-small font-bold leading-none whitespace-nowrap ${className}`}>{text}</kbd>
}

function Hint({ of, children }: { of: ControllerKey | ControllerKey[]; children: ReactNode }) {
  return (
    <span className="flex items-center gap-1.5 whitespace-nowrap">
      {[of].flat().map((key) => (
        <ControllerKeyCap key={key} of={key} />
      ))}
      {children}
    </span>
  )
}

/** What an icon is called: there's no mouse to point at it with. */
function nameOf(control: HTMLElement): string | null {
  return control.getAttribute('title') ?? control.getAttribute('aria-label') ?? control.closest('label')?.getAttribute('title') ?? null
}

/** In the on-screen keyboard, which can be anywhere over the map. */
export function KeyboardHints() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 pt-1 text-small text-ink">
      <Hint of="a">{t('Type')}</Hint>
      <Hint of="x">{t('Erase')}</Hint>
      <Hint of="y">{t('Space')}</Hint>
      <Hint of={['lb', 'rb']}>{t('Move the cursor')}</Hint>
      <Hint of="b">{t('Done')}</Hint>
    </div>
  )
}

/** `turns`: the view is in 3D, to fly around in. */
export function ControllerHints({ turns }: { turns: boolean }) {
  const inUse = useController((s) => s.inUse)
  const control = useSyncExternalStore(subscribeFocus, focusedControl)
  const typing = useTyping((s) => s.field !== null)
  if (!inUse) return null
  const name = control ? nameOf(control) : null
  const area = control?.closest<HTMLElement>('[data-area]')?.dataset.area
  return (
    // While typing the keyboard has its own. This one keeps its place, so the map stays still.
    <div className={`glass flex min-h-8 items-center justify-center gap-x-4 gap-y-1 rounded-field px-3 py-1.5 text-small text-ink ${typing ? 'invisible' : ''}`}>
      {name && <span className="min-w-0 flex-1 truncate font-semibold">{name}</span>}
      <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1">
        {control ? (
          <>
            <Hint of="a">{isTextField(control) ? t('Type') : t('Select')}</Hint>
            {area === 'sidebar' && <Hint of="x">{t('Menu')}</Hint>}
            <Hint of="right">{t('Scroll')}</Hint>
            {area && <Hint of={['lb', 'rb']}>{t('Next panel')}</Hint>}
            <Hint of="b">{t('Back')}</Hint>
          </>
        ) : (
          <>
            <Hint of="left">{turns ? t('Fly') : t('Move')}</Hint>
            {turns && <Hint of="right">{t('Look around')}</Hint>}
            <Hint of="triggers">{turns ? t('Down and up') : t('Zoom')}</Hint>
            <Hint of="dpad">{t('Next pin')}</Hint>
            <Hint of="a">{t('Select')}</Hint>
            <Hint of="x">{t('Menu')}</Hint>
            <Hint of="y">{t('Search')}</Hint>
            <Hint of={['lb', 'rb']}>{t('Panels')}</Hint>
            <Hint of="view">{t('My position')}</Hint>
            <Hint of="start">{t('Settings')}</Hint>
            <Hint of="b">{t('Close')}</Hint>
          </>
        )}
      </div>
    </div>
  )
}

/** Where A selects: the middle of the map, which moves under it. Dimmed while a panel has the controller. */
export function ControllerCursor() {
  const inUse = useController((s) => s.inUse)
  const onMap = useSyncExternalStore(subscribeFocus, focusedControl) === null
  useEffect(() => {
    if (!inUse) return
    if (onMap) hover()
    return stopHover
  }, [inUse, onMap])
  if (!inUse) return null
  return (
    <svg
      aria-hidden
      viewBox="-20 -20 40 40"
      className={`pointer-events-none absolute left-1/2 top-1/2 size-10 -translate-1/2 transition-opacity ${onMap ? '' : 'opacity-35'}`}
      fill="none"
      strokeLinecap="round"
    >
      {/* Light on dark: it's seen on snow and on the sea. */}
      {[
        { stroke: 'rgb(0 0 0 / 0.6)', strokeWidth: 5 },
        { stroke: '#fff', strokeWidth: 2.2 },
      ].map((line) => (
        <path key={line.strokeWidth} d="M-17 0H-9M9 0H17M0 -17V-9M0 9V17" {...line} />
      ))}
      <circle r="1.8" fill="#fff" stroke="rgb(0 0 0 / 0.6)" />
    </svg>
  )
}
