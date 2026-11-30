import { beforeEach, describe, expect, it, vi } from 'vitest'

// The backend's fog files, in memory.
const saved = vi.hoisted(() => ({ fog: new Map<string, Uint8Array>(), failSaves: false }))

vi.mock('@tauri-apps/api/event', () => ({ emit: () => Promise.resolve(), listen: () => Promise.resolve(() => {}) }))
vi.mock('../lib/backend', () => ({
  backend: {
    saveFog: (game: string, world: string, file: Uint8Array) => (saved.failSaves ? Promise.reject(new Error('disk full')) : Promise.resolve(void saved.fog.set(`${game}/${world}`, file))),
    logUiError: () => Promise.resolve(),
  },
}))

import { decodeFog, emptyFog, exploredAt, reveal, saveFog } from '../lib/fog'
import type { Projection } from '../lib/projection'
import { flushFog, mergeFriendFog, showFog, useFogStore } from './fog'

const p: Projection = { east: 'x', north: 'z', up: 'y', minEast: -400, maxEast: 400, minNorth: -400, maxNorth: 400 }

/** Explores around (east, 0) in the loaded fog, the way a friend's fog arriving does. */
function explore(east: number) {
  const theirs = emptyFog(p, 1)
  reveal(theirs, east, 0, 40)
  mergeFriendFog(saveFog(theirs))
}

beforeEach(() => {
  saved.fog.clear()
  saved.failSaves = false
})

describe('mergeFriendFog', () => {
  it('adds what a friend explored', () => {
    const mine = emptyFog(p, 1)
    useFogStore.setState({ key: 'k', fog: mine })
    explore(200)
    expect(exploredAt(mine, 200, 0)).toBe(true)
  })
})

describe('leaving a world', () => {
  it("keeps what couldn't be saved for its own world, not the next one's", async () => {
    showFog('sotf', 'sp:1', null, emptyFog(p, 1))
    explore(200)
    saved.failSaves = true
    expect(await flushFog()).toBe(false)

    // The map moves on while the first world's fog is still unsaved.
    showFog('sotf', 'sp:2', null, emptyFog(p, 1))
    explore(-200)
    saved.failSaves = false
    expect(await flushFog()).toBe(true)

    const first = decodeFog(saved.fog.get('sotf/sp:1'), emptyFog(p, 1))
    const second = decodeFog(saved.fog.get('sotf/sp:2'), emptyFog(p, 1))
    expect([exploredAt(first, 200, 0), exploredAt(first, -200, 0)]).toEqual([true, false])
    expect([exploredAt(second, 200, 0), exploredAt(second, -200, 0)]).toEqual([false, true])
  })

  it('joins what it still owes a world with its file when the map comes back first', async () => {
    showFog('sotf', 'sp:1', null, emptyFog(p, 1))
    explore(200)
    saved.failSaves = true
    await flushFog()
    showFog('sotf', 'sp:2', null, emptyFog(p, 1))

    showFog('sotf', 'sp:1', null, emptyFog(p, 1))

    const back = useFogStore.getState().fog
    expect(back && exploredAt(back, 200, 0)).toBe(true)
    saved.failSaves = false
    expect(await flushFog()).toBe(true)
    expect(exploredAt(decodeFog(saved.fog.get('sotf/sp:1'), emptyFog(p, 1)), 200, 0)).toBe(true)
  })
})
