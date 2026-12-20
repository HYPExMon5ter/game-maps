import { describe, expect, it } from 'vitest'
import { iconStyle, withMarkerSet, type GameDefinition } from './game'
import { isMarkerArt, parseMarkerSet, playerLooks, playerMarker } from './markerSet'

describe('parseMarkerSet', () => {
  it('reads a set as markers.py writes it', () => {
    const set = parseMarkerSet({
      categories: { cave: 'game:marker-cave', ore: 'game:item-marker-ore' },
      player: 'game:marker-player',
      friend: 'game:item-marker-friend',
      pointing: ['game:marker-player'],
    })
    expect(set).toEqual({
      categories: { cave: 'game:marker-cave', ore: 'game:item-marker-ore' },
      player: 'game:marker-player',
      friend: 'game:item-marker-friend',
      players: [],
      pointing: ['game:marker-player'],
    })
  })

  it('takes only the pack’s own marker pictures', () => {
    const set = parseMarkerSet({
      categories: { cave: 'game:icoMap_cave', loot: 'user:x.png', web: 'https://x/y.png', 'Bad Id': 'game:marker-bad', ok: 'game:marker-ok' },
      player: 'game:../marker-player',
      friend: 42,
    })
    expect(set).toEqual({ categories: { ok: 'game:marker-ok' }, players: [], pointing: [] })
  })

  it('turns only pictures that stand for people', () => {
    const set = parseMarkerSet({ categories: { cave: 'game:marker-cave' }, player: 'game:marker-player', pointing: ['game:marker-cave', 'game:marker-player', 'game:marker-player'] })
    expect(set?.pointing).toEqual(['game:marker-player'])
  })

  it('makes the first look the player’s marker when the set names none', () => {
    const set = parseMarkerSet({
      categories: {},
      players: [
        { id: 'female', name: 'Female', icon: 'game:marker-player-female' },
        { id: 'female', name: 'Again', icon: 'game:marker-player-x' },
        { id: 'male', name: ' Male ', icon: 'game:marker-player-male' },
        { id: 'blank', name: '  ', icon: 'game:marker-player-blank' },
        { id: 'bad', name: 'Bad', icon: 'game:card-x' },
      ],
    })
    expect(set?.player).toBe('game:marker-player-female')
    expect(set?.players).toEqual([
      { id: 'female', name: 'Female', icon: 'game:marker-player-female' },
      { id: 'male', name: 'Male', icon: 'game:marker-player-male' },
    ])
  })

  it('is nothing for a file that is not a set', () => {
    expect(parseMarkerSet(null)).toBeNull()
    expect(parseMarkerSet([])).toBeNull()
    expect(parseMarkerSet('x')).toBeNull()
  })
})

describe('playerMarker', () => {
  const set = parseMarkerSet({
    categories: {},
    player: 'game:marker-player',
    players: [{ id: 'female', name: 'Female', icon: 'game:marker-player-female' }],
  })!

  it('is the look the player picked while the pack has it', () => {
    expect(playerMarker(set, 'female')).toBe('game:marker-player-female')
    expect(playerMarker(set, 'gone')).toBe('game:marker-player')
    expect(playerMarker(set, null)).toBe('game:marker-player')
    expect(playerMarker(undefined, 'female')).toBeUndefined()
  })
})

describe('playerLooks', () => {
  it('offers the set’s own marker first, then its other looks', () => {
    const set = parseMarkerSet({
      categories: {},
      player: 'game:marker-player',
      players: [{ id: 'female', name: 'Female', icon: 'game:marker-player-female' }],
    })!
    expect(playerLooks(set)).toEqual([
      { id: null, name: null, icon: 'game:marker-player' },
      { id: 'female', name: 'Female', icon: 'game:marker-player-female' },
    ])
  })

  it('has nothing more to offer when the own marker is one of the looks', () => {
    const set = parseMarkerSet({ categories: {}, players: [{ id: 'female', name: 'Female', icon: 'game:marker-player-female' }] })!
    expect(playerLooks(set)).toHaveLength(1)
    expect(playerLooks(parseMarkerSet({ categories: {}, player: 'game:marker-player' })!)).toHaveLength(1)
    expect(playerLooks(undefined)).toEqual([])
  })
})

describe('marker pictures', () => {
  it('draws symbols in the frame’s glyph colour and art as items', () => {
    expect(iconStyle('game:marker-cave')).toBe('marker')
    expect(iconStyle('game:item-marker-ore')).toBe('item')
    expect(isMarkerArt('game:marker-cave')).toBe(true)
    expect(isMarkerArt('game:item-marker-ore')).toBe(true)
    expect(isMarkerArt('game:item-copper')).toBe(false)
  })

  it('gives each category its marker and keeps the rest', () => {
    const game = { id: 'g', categories: [{ id: 'cave', icon: 'builtin:cave' }, { id: 'custom', icon: 'builtin:pin' }] } as unknown as GameDefinition
    const set = parseMarkerSet({ categories: { cave: 'game:marker-cave', gone: 'game:marker-gone' } })
    const shown = withMarkerSet(game, set)
    expect(shown.categories.map((c) => c.icon)).toEqual(['game:marker-cave', 'builtin:pin'])
    expect(shown.markerSet).toBe(set)
    expect(withMarkerSet(game, null)).toBe(game)
  })
})
