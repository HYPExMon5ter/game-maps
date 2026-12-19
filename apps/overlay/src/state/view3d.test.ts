import { describe, expect, it } from 'vitest'
import type { PackStatus, RemotePack } from '../lib/backend'
import type { Map3D } from '../lib/map3d'
import type { LocalPlayer } from '../lib/protocol'
import { AUTO_CLIP_ABOVE, clipAbove, clipHeight, download3d, isUnderground, playerPlace, turnBetween } from './view3d'

const remote = (size: number, extras?: Record<string, RemotePack>): RemotePack => ({ version: '1', url: '', sha256: '', size, extras })

function pack(p: Partial<PackStatus>): PackStatus {
  return { game_id: 'sotf', installed: '1', available: remote(30, { '3d': remote(11_000_000) }), downloading: null, error: null, extras: {}, ...p }
}

describe('download3d', () => {
  it('offers the 3D map when it is published and not here', () => {
    expect(download3d(pack({}))).toEqual({ state: 'available', size: 11_000_000, error: null })
  })

  it('reports progress while downloading', () => {
    const p = pack({ extras: { '3d': { installed: null, downloading: { received: 25, total: 100 }, error: null } } })
    expect(download3d(p)).toEqual({ state: 'downloading', progress: 0.25, total: 100 })
  })

  it('is installed once downloaded, or from the repository in development', () => {
    expect(download3d(pack({ extras: { '3d': { installed: '1', downloading: null, error: null } } })).state).toBe('installed')
    expect(download3d(pack({ available: null, extras: { '3d': { installed: 'development', downloading: null, error: null } } })).state).toBe('installed')
  })

  it('keeps a failed download on offer, with its error', () => {
    const p = pack({ extras: { '3d': { installed: null, downloading: null, error: 'download failed' } } })
    expect(download3d(p)).toEqual({ state: 'available', size: 11_000_000, error: 'download failed' })
  })

  it('has nothing to offer without a published 3D map', () => {
    expect(download3d(pack({ available: remote(30) })).state).toBe('none')
    expect(download3d(undefined).state).toBe('none')
  })
})

describe('isUnderground', () => {
  const player = (y: number, layer: LocalPlayer['layer'] = 'surface'): LocalPlayer => ({ position: { x: 5, y, z: 5 }, forward: null, layer })
  const area = { id: 'den', name: 'Den', min: [0, -40, 0] as [number, number, number], max: [10, -20, 10] as [number, number, number] }

  it('goes by the layer the game says a player is in', () => {
    expect(isUnderground({ meshes: [] }, player(-30))).toBe(false)
    expect(isUnderground(null, player(0, 'caves'))).toBe(true)
    expect(isUnderground(null, null)).toBe(false)
  })

  it('goes by the areas where the map has no such layer', () => {
    const data: Map3D = { meshes: [], underground: { areas: [area], objects: { file: '', look: { gain: 1, gamma: 1 } } } }
    expect(isUnderground(data, player(-30))).toBe(true)
    expect(isUnderground(data, player(0))).toBe(false)
  })
})

describe('playerPlace', () => {
  const player = (x: number, y: number): LocalPlayer => ({ position: { x, y, z: 5 }, forward: null, layer: 'surface' })
  const place = (id: string, min: [number, number, number], max: [number, number, number]) => ({ id, name: id, min, max })
  const data: Map3D = { meshes: [], underground: { apart: true, areas: [place('cave', [0, -50, 0], [100, 0, 100]), place('cellar', [0, -20, 0], [10, -10, 10]), place('barn', [500, 0, 0], [520, 9, 20])] } }

  it('is the place a player is in, the smaller where they overlap', () => {
    expect(playerPlace(data, player(510, 1))).toBe('barn')
    expect(playerPlace(data, player(5, -15))).toBe('cellar')
    expect(playerPlace(data, player(50, -30))).toBe('cave')
    expect(isUnderground(data, player(510, 1))).toBe(true)
  })

  it('is none outside of them all, or without such places', () => {
    expect(playerPlace(data, player(300, 1))).toBeNull()
    expect(playerPlace(data, null)).toBeNull()
    expect(playerPlace({ meshes: [] }, player(5, -15))).toBeNull()
    expect(isUnderground(data, player(300, 1))).toBe(false)
  })
})

describe('clipHeight', () => {
  it('cuts above the player by the headroom the map gives, or the usual one', () => {
    const interiors: Map3D = { meshes: [], underground: { areas: [], headroom: 2.4 } }
    expect(clipAbove(interiors)).toBe(2.4)
    expect(clipAbove({ meshes: [] })).toBe(AUTO_CLIP_ABOVE)
    expect(clipHeight({ mode: 'auto' }, 4, 1, clipAbove(interiors))).toBe(6.4)
    expect(clipHeight({ mode: 'auto' }, 4, 100)).toBe(4 + AUTO_CLIP_ABOVE * 100)
    expect(clipHeight({ mode: 'auto' }, null, 1, 2.4)).toBeNull()
    expect(clipHeight({ mode: 'height', height: 7 }, 4, 1, 2.4)).toBe(7)
  })
})

describe('turnBetween', () => {
  it('takes the short way round, either way', () => {
    expect(turnBetween(0, 180)).toBe(-180)
    expect(turnBetween(-179, 180)).toBe(-1)
    expect(turnBetween(170, -170)).toBe(20)
    expect(turnBetween(10, 350)).toBe(-20)
    expect(turnBetween(90, 90)).toBe(0)
  })
})
