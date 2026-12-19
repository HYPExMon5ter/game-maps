// The app's own keyboard, for a controller or a finger (see `lib/typing`). The text field
// keeps the browser's focus, so it behaves as with any other keyboard; which key the
// controller is on is kept here.

import { ArrowBigUp, ChevronLeft, ChevronRight, Delete, Space } from 'lucide-react'
import { useCallback, useEffect, useImperativeHandle, useMemo, useState, type Ref } from 'react'
import { activeLocale, t, useLanguage } from '../i18n'
import { useController, type Button } from '../lib/controller'
import { eraseText, insertText, keyboardInput, keyRows, moveCaret, nextKey, stopTyping, useTyping, watchTyping, type Key, type KeyboardInput, type Layout, type TextField } from '../lib/typing'
import { useUiScale } from '../lib/uiScale'
import { KeyboardHints } from './ControllerHints'

/** How wide a letter is (CSS pixels), and the space between keys. */
const KEY_WIDTH = 46
const KEY_GAP = 5

export function OnScreenKeyboard() {
  const field = useTyping((s) => s.field)
  useEffect(() => watchTyping(), [])
  return field && <Keyboard field={field} input={keyboardInput} />
}

function Keyboard({ field, input }: { field: TextField; input: Ref<KeyboardInput> }) {
  useLanguage()
  const uiScale = useUiScale()
  const controller = useController((s) => s.inUse)
  const language = activeLocale()
  const [layout, setLayout] = useState<Omit<Layout, 'language'>>({ symbols: false, shift: false, latin: false })
  const rows = useMemo(() => keyRows({ language, ...layout }), [language, layout])
  const [chosen, setAt] = useState({ row: 1, key: 0 })
  // Another layout can have fewer keys.
  const row = Math.min(chosen.row, rows.length - 1)
  const at = { row, key: Math.min(chosen.key, rows[row].length - 1) }
  // In the other half of the screen, so what's written can be seen.
  const [onTop] = useState(() => {
    const box = field.getBoundingClientRect()
    return box.top + box.height / 2 > window.innerHeight / 2
  })

  useEffect(() => {
    field.addEventListener('blur', stopTyping)
    return () => field.removeEventListener('blur', stopTyping)
  }, [field])

  const write = useCallback(
    (text: string) => {
      insertText(field, text)
      setLayout((l) => (l.shift ? { ...l, shift: false } : l))
    },
    [field],
  )

  const press = useCallback(
    ({ id, action }: Key) => {
      // Its card may have been closed meanwhile.
      if (!field.isConnected) return stopTyping()
      switch (action) {
        case undefined:
          return write(id)
        case 'space':
          return write(' ')
        case 'erase':
          return eraseText(field)
        case 'left':
          return moveCaret(field, -1)
        case 'right':
          return moveCaret(field, 1)
        case 'done':
          return stopTyping()
        case 'shift':
          return setLayout((l) => ({ ...l, shift: !l.shift }))
        case 'alphabet':
          return setLayout((l) => ({ ...l, latin: !l.latin }))
        default:
          return setLayout((l) => ({ ...l, shift: false, symbols: action === 'symbols' }))
      }
    },
    [field, write],
  )

  useImperativeHandle(input, () => ({
    step: (direction) => setAt(nextKey(rows, at, direction)),
    press: (button) => {
      const action = SHORTCUTS[button]
      if (button === 'a') press(rows[at.row][at.key])
      else if (action) press({ id: action, action, wide: 1 })
    },
  }))

  return (
    <div
      className={`glass surface-in fixed left-1/2 z-60 flex -translate-x-1/2 flex-col items-center rounded-panel p-2.5 ${onTop ? 'top-3 tv:top-6' : 'bottom-3 tv:bottom-6'}`}
      style={{ zoom: uiScale, gap: KEY_GAP }}
      role="group"
      aria-label={t('Keyboard')}
      // The field keeps the focus.
      onPointerDown={(e) => e.preventDefault()}
      onMouseDown={(e) => e.preventDefault()}
    >
      {rows.map((keys, r) => (
        <div key={r} className="flex" style={{ gap: KEY_GAP }}>
          {keys.map((key, k) => (
            <button
              key={k}
              type="button"
              tabIndex={-1}
              aria-label={keyName(key)}
              title={keyName(key)}
              className={`grid h-10 cursor-pointer place-items-center rounded-lg border-b-2 border-line-strong text-title transition-colors active:bg-accent active:text-accent-ink ${
                controller && r === at.row && k === at.key
                  ? 'bg-accent text-accent-ink outline-3 outline-offset-1 outline-focus'
                  : key.action === 'done'
                    ? 'bg-accent text-accent-ink hover:bg-accent-strong'
                    : key.action === 'shift' && layout.shift
                      ? 'bg-ink text-panel'
                      : key.action
                        ? 'bg-well-strong hover:bg-raised'
                        : 'bg-raised hover:bg-hover'
              }`}
              style={{ width: key.wide * KEY_WIDTH + (key.wide - 1) * KEY_GAP }}
              onClick={() => {
                setAt({ row: r, key: k })
                press(key)
              }}
            >
              <KeyFace of={key} latin={layout.latin} />
            </button>
          ))}
        </div>
      ))}
      {controller && <KeyboardHints />}
    </div>
  )
}

/** What the controller's other buttons do, so the hands needn't go to the edge for them. */
const SHORTCUTS: Partial<Record<Button, Key['action']>> = { b: 'done', start: 'done', x: 'erase', y: 'space', lb: 'left', rb: 'right', leftStick: 'shift' }

function keyName({ id, action }: Key): string | undefined {
  switch (action) {
    case undefined:
      return undefined
    case 'shift':
      return t('Capital letter')
    case 'symbols':
      return t('Symbols')
    case 'letters':
      return t('Letters')
    case 'alphabet':
      return t('Other alphabet')
    case 'left':
      return t('Move the cursor left')
    case 'right':
      return t('Move the cursor right')
    case 'erase':
      return t('Erase')
    case 'space':
      return t('Space')
    case 'done':
      return t('Done')
    default:
      return id
  }
}

function KeyFace({ of: { id, action }, latin }: { of: Key; latin: boolean }) {
  switch (action) {
    case undefined:
      return id
    case 'shift':
      return <ArrowBigUp className="size-5" />
    case 'symbols':
      return <span className="text-body">?!#</span>
    case 'letters':
      return <span className="text-body">{activeLocale() === 'ru' && !latin ? 'АБВ' : 'ABC'}</span>
    case 'alphabet':
      return <span className="text-body">{latin ? 'АБВ' : 'ABC'}</span>
    case 'left':
      return <ChevronLeft className="size-5" />
    case 'right':
      return <ChevronRight className="size-5" />
    case 'erase':
      return <Delete className="size-5" />
    case 'space':
      return <Space className="size-5" />
    default:
      return <span className="text-body font-semibold">{t('Done')}</span>
  }
}
