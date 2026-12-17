// Typing without a keyboard: which text field the app's own keyboard writes to, and what's on
// its keys (see `ui/OnScreenKeyboard`). Steam's keyboard can't be shown over the map.

import { create } from 'zustand'
import type { BuiltinLanguage } from '../i18n/languages'
import type { Button, Direction } from './controller'
import { inGameMode } from './screen'

export type TextField = HTMLInputElement | HTMLTextAreaElement

const TEXT_TYPES = ['text', 'search']

export function isTextField(el: Element | null): el is TextField {
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TEXT_TYPES.includes(el.type))
}

/** The field being written to on the app's keyboard, if any. */
export const useTyping = create<{ field: TextField | null }>(() => ({ field: null }))

/** The keyboard while it's open, for the controller. */
export interface KeyboardInput {
  step(direction: Direction): void
  press(button: Exclude<Button, Direction>): void
}

export const keyboardInput: { current: KeyboardInput | null } = { current: null }

export function typeInto(field: TextField) {
  field.focus()
  field.setSelectionRange(field.value.length, field.value.length)
  useTyping.setState({ field })
}

export function stopTyping() {
  if (useTyping.getState().field) useTyping.setState({ field: null })
}

/** Puts `text` where the cursor is, and lets the field's owner know as a keyboard would. */
export function insertText(field: TextField, text: string) {
  field.setRangeText(text, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, 'end')
  field.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }))
}

/** What's selected, else the character before the cursor. */
export function eraseText(field: TextField) {
  const end = field.selectionEnd ?? field.value.length
  let start = field.selectionStart ?? end
  if (start === end) start -= [...field.value.slice(0, start)].at(-1)?.length ?? 0
  if (start === end) return
  field.setRangeText('', start, end, 'end')
  field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }))
}

export function moveCaret(field: TextField, by: 1 | -1) {
  const at = Math.min(Math.max((field.selectionEnd ?? field.value.length) + by, 0), field.value.length)
  field.setSelectionRange(at, at)
}

/**
 * Brings the keyboard up when a text field is tapped in Steam's Game mode, where the system
 * has none, and takes it away again when a real one is used.
 */
export function watchTyping(page: Window = window): () => void {
  const onClick = (e: Event) => {
    const el = e.target instanceof Element ? e.target : null
    if (e.isTrusted && inGameMode() && isTextField(el)) useTyping.setState({ field: el })
  }
  const onKey = (e: Event) => {
    if (e.isTrusted) stopTyping()
  }
  page.addEventListener('click', onClick)
  page.addEventListener('keydown', onKey, true)
  return () => {
    page.removeEventListener('click', onClick)
    page.removeEventListener('keydown', onKey, true)
  }
}

// --- the keys -------------------------------------------------------------------------

/** What a key does, for those that don't write what's on them. */
export type KeyAction = 'shift' | 'symbols' | 'letters' | 'alphabet' | 'left' | 'right' | 'erase' | 'space' | 'done'

export interface Key {
  /** The character it writes, or what it does. */
  id: string
  action?: KeyAction
  /** Its width, in letters. */
  wide: number
}

const DIGITS = '1234567890'
const LATIN = ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']
const CYRILLIC = ['йцукенгшщзхъ', 'фывапролджэё', 'ячсмитьбю']
const SYMBOLS = ['1234567890', '.,;:!?¡¿\'"', '()[]/\\-_+=', '@#&%*°€$£~']

/**
 * The letters of each language. Chinese is written with Latin letters: choosing characters
 * from what's typed takes an input method, which is the system's.
 */
function letters(language: BuiltinLanguage, latin: boolean): string[] {
  if (language === 'ru' && !latin) return [DIGITS, ...CYRILLIC]
  if (language === 'es') return [DIGITS, LATIN[0], `${LATIN[1]}ñ`, LATIN[2], 'áéíóúü']
  if (language === 'pt-BR') return [DIGITS, LATIN[0], `${LATIN[1]}ç`, LATIN[2], 'áâãàéêíóôõú']
  return [DIGITS, ...LATIN]
}

export interface Layout {
  language: BuiltinLanguage
  symbols: boolean
  shift: boolean
  /** Russian: Latin letters instead, as names in games often have. */
  latin: boolean
}

/** The keyboard's rows. */
export function keyRows({ language, symbols, shift, latin }: Layout): Key[][] {
  const rows = symbols ? SYMBOLS : letters(language, latin)
  const keys = rows.map((row) => [...row].map((c): Key => ({ id: shift ? c.toLocaleUpperCase(language) : c, wide: 1 })))
  const act = (action: KeyAction, wide: number): Key => ({ id: action, action, wide })
  return [
    ...keys,
    [
      ...(symbols ? [act('letters', 1.5)] : [act('shift', 1.5), act('symbols', 1.5)]),
      ...(language === 'ru' && !symbols ? [act('alphabet', 1.5)] : []),
      act('space', 4),
      act('left', 1),
      act('right', 1),
      act('erase', 1.5),
      act('done', 2),
    ],
  ]
}

/** Where the middle of a key is, rows being centered on each other. */
function middle(row: Key[], index: number): number {
  const before = row.slice(0, index).reduce((sum, k) => sum + k.wide, 0)
  return before + row[index].wide / 2 - row.reduce((sum, k) => sum + k.wide, 0) / 2
}

export interface Place {
  row: number
  key: number
}

/** The next key that way: around the ends of a row, and the nearest one in the row above or below. */
export function nextKey(rows: Key[][], at: Place, direction: Direction): Place {
  const row = rows[at.row]
  if (direction === 'left' || direction === 'right') {
    return { row: at.row, key: (at.key + (direction === 'right' ? 1 : row.length - 1)) % row.length }
  }
  const to = (at.row + (direction === 'down' ? 1 : rows.length - 1)) % rows.length
  const x = middle(row, at.key)
  const away = rows[to].map((_, i) => Math.abs(middle(rows[to], i) - x))
  return { row: to, key: away.indexOf(Math.min(...away)) }
}
