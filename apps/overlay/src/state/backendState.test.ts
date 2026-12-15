import { describe, expect, it, vi } from 'vitest'

const logged = vi.hoisted(() => vi.fn())
vi.mock('../lib/backend', () => ({ backend: {}, events: {} }))
vi.mock('../lib/errors', () => ({ logUiError: logged }))

import { follow } from './backendState'

/** A value whose question and announcements are answered by hand. */
function source() {
  let announce: (v: string) => void = () => {}
  let answer: (v: string) => void = () => {}
  const stop = vi.fn()
  return {
    listen: (cb: (v: string) => void) => {
      announce = cb
      return Promise.resolve(stop)
    },
    ask: () => new Promise<string>((resolve) => (answer = resolve)),
    announce: (v: string) => announce(v),
    answer: (v: string) => answer(v),
    stop,
  }
}

const settled = () => new Promise((r) => setTimeout(r, 0))

describe('follow', () => {
  it('shows the answer, then what changes', async () => {
    const s = source()
    const shown: string[] = []
    follow(s.listen, s.ask, (v) => shown.push(v))
    await settled()
    s.answer('first')
    await settled()
    s.announce('second')
    expect(shown).toEqual(['first', 'second'])
  })

  it('does not put an older answer over an announcement', async () => {
    const s = source()
    const shown: string[] = []
    follow(s.listen, s.ask, (v) => shown.push(v))
    await settled()
    s.announce('new')
    s.answer('old')
    await settled()
    expect(shown).toEqual(['new'])
  })

  it('says nothing once stopped', async () => {
    const s = source()
    const shown: string[] = []
    const stop = follow(s.listen, s.ask, (v) => shown.push(v))
    await settled()
    stop()
    s.answer('late')
    s.announce('later')
    await settled()
    expect(shown).toEqual([])
    expect(s.stop).toHaveBeenCalled()
  })

  it('logs a question that fails, without an unhandled rejection', async () => {
    const stop = follow<string>(() => Promise.reject(new Error('gone')), () => Promise.resolve(''), () => {})
    await settled()
    stop()
    await settled()
    expect(logged).toHaveBeenCalled()
  })
})
