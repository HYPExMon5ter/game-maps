import { describe, expect, it } from 'vitest'
import { keyRows, nextKey, type Layout } from './typing'

const layout = (over: Partial<Layout> = {}): Layout => ({ language: 'en', symbols: false, shift: false, latin: false, ...over })
const typed = (over?: Partial<Layout>) => keyRows(layout(over)).slice(0, -1).map((row) => row.map((k) => k.id).join(''))
const actions = (over?: Partial<Layout>) => keyRows(layout(over)).at(-1)?.map((k) => k.action)

describe('keyRows', () => {
  it('has the letters of each language', () => {
    expect(typed()).toEqual(['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'])
    expect(typed({ language: 'es' }).join('')).toMatch(/ñ.*áéíóúü/)
    expect(typed({ language: 'pt-BR' }).join('')).toMatch(/ç.*áâãàéêíóôõú/)
    const russian = typed({ language: 'ru' }).slice(1).join('')
    expect([...russian].sort((a, b) => a.localeCompare(b, 'ru')).join('')).toBe('абвгдеёжзийклмнопрстуфхцчшщъыьэюя')
  })
  it('writes Chinese with Latin letters', () => expect(typed({ language: 'zh-CN' })).toEqual(typed()))
  it('lets Russian change to Latin letters, for names in games', () => {
    expect(typed({ language: 'ru', latin: true })).toEqual(typed())
    expect(actions({ language: 'ru' })).toContain('alphabet')
    expect(actions()).not.toContain('alphabet')
  })
  it('has capital letters and symbols', () => {
    expect(typed({ language: 'es', shift: true })[2]).toBe('ASDFGHJKLÑ')
    expect(actions({ symbols: true })).toEqual(['letters', 'space', 'left', 'right', 'erase', 'done'])
  })
})

describe('nextKey', () => {
  const rows = keyRows(layout())
  const id = (at: { row: number; key: number }) => rows[at.row][at.key].id
  it('goes around the end of a row', () => {
    expect(id(nextKey(rows, { row: 1, key: 9 }, 'right'))).toBe('q')
    expect(id(nextKey(rows, { row: 1, key: 0 }, 'left'))).toBe('p')
  })
  it('goes to the key above or below', () => {
    expect(id(nextKey(rows, { row: 1, key: 4 }, 'up'))).toBe('5')
    expect(id(nextKey(rows, { row: 3, key: 3 }, 'down'))).toBe('space')
  })
  it('comes from the last row to the first', () => expect(nextKey(rows, { row: 4, key: 2 }, 'down').row).toBe(0))
})
