import { describe, expect, it } from 'vitest'
import type { Pin } from './game'
import { GAME_PING_ICON, LiveMarkerFilter, markerIcon, markerLook, markerName, matchingMarkers, withoutAppPings } from './markers'
import type { Marker } from './protocol'

const cart: Pin = { id: 'c', category: 'vehicle', name: 'Golf Cart', icon: 'game:GolfCartIcon', position: { x: 100, y: 10, z: 100 } }
const marker = (id: string, icon: string, x: number, kind: Marker['kind'] = 'locator'): Marker => ({
  id,
  kind,
  label: null,
  icon,
  position: { x, y: 10, z: 100 },
})

describe('player marker appearance', () => {
  const art = { flags: { MarkerBuilding: [null, 'T_UI_Flag_Map_Home'], PlayerWaypoint: ['T_UI_PlayerIcon_Max'] }, palette: ['#ae4547', '#45ae92'] }
  const appearance: NonNullable<Marker['appearance']> = { group: 'MarkerBuilding', variant: 1, color_variant: 0, color: null }
  const m = { ...marker('custom', 'builtin:signpost', 0), appearance }
  it('uses the actual brush slot, palette and direct color without changing the marker id', () => {
    expect(markerLook(m, art)).toEqual({ icon: 'game:T_UI_Flag_Map_Home', color: '#ae4547' })
    expect(markerLook({ ...m, appearance: { ...appearance, color_variant: 1 } }, art).color).toBe('#45ae92')
    expect(markerLook({ ...m, appearance: { ...appearance, color: [0, 52, 170] } }, art).color).toBe('#0034aa')
  })
  it('keeps the generic icon for an older pack, empty slot or new game variant', () => {
    expect(markerLook(m).icon).toBe('builtin:signpost')
    for (const variant of [-1, 0, 99]) expect(markerLook({ ...m, appearance: { ...appearance, variant } }, art).icon).toBe('builtin:signpost')
    expect(markerLook({ ...m, appearance: { ...appearance, group: 'Unknown' } }, art).icon).toBe('builtin:signpost')
  })
  it("falls back to the game's plain flag where the pack has one, in the marker's colour", () => {
    const flags = { MarkerBuilding: [null, 'T_UI_Flag_Map_Home', 'T_UI_Flag_Map_Default'] }
    expect(markerLook({ ...m, appearance: { ...appearance, variant: 99 } }, { ...art, flags })).toEqual({ icon: 'game:T_UI_Flag_Map_Default', color: '#ae4547' })
  })
  it("draws a waypoint as its player's", () => {
    const waypoint = { ...m, appearance: { group: 'PlayerWaypoint', variant: 0, color_variant: -1, color: [251, 236, 133] as [number, number, number] } }
    expect(markerLook(waypoint, art)).toEqual({ icon: 'game:T_UI_PlayerIcon_Max', color: '#fbec85', shape: 'waypoint' })
  })
})

describe('LiveMarkerFilter', () => {
  const filter = new LiveMarkerFilter([cart], 1)
  it('hides markers that duplicate a static pin', () => {
    expect(filter.visible([marker('a', 'GolfCartIcon', 102)])).toEqual([])
  })
  it('keeps moved vehicles and markers without a pin', () => {
    const moved = marker('b', 'GolfCartIcon', 300)
    const placed = marker('c', 'GPSTrackerIcon', 100)
    expect(filter.visible([moved, placed])).toEqual([moved, placed])
  })
  it('keeps selected and tracked markers and objectives even over matching pins', () => {
    const exact = marker('a', 'GolfCartIcon', 100)
    expect(filter.visible([exact], 'a')).toEqual([exact])
    expect(filter.visible([exact], null, 'a')).toEqual([exact])
    expect(filter.visible([{ ...exact, kind: 'objective' }])).toHaveLength(1)
  })
  it('matches personal marker names with the same spelling rules as the pin index', () => {
    const named = (label: string) => ({ ...marker(label, 'GPSTrackerIcon', 20), label })
    const list = [named('Ёлка'), named('São João'), named('Йод')]
    expect(matchingMarkers(list, 'елка')).toEqual([list[0]])
    expect(matchingMarkers(list, 'sao joao')).toEqual([list[1]])
    expect(matchingMarkers(list, 'иод')).toEqual([])
  })
  it('searches marker names, leaves companions in their own list and preserves duplicate labels', () => {
    const list = [marker('b', 'GolfCartIcon', 20), marker('a', 'GolfCartIcon', 30), marker('c', 'GolfCartIcon', 40, 'companion')]
    expect(matchingMarkers(list, ' CART ').map((m) => m.id)).toEqual(['b', 'a'])
    expect(matchingMarkers(undefined, '')).toEqual([])
  })
  it('leaves companions to the player markers', () => {
    expect(filter.visible([marker('k', 'RobbyLogo', 0, 'companion')])).toEqual([])
  })
  it('keeps iconless waypoints and resolves the same icon in the map and the details card', () => {
    const waypoint = { ...marker('w', '', 0), icon: null, label: 'Your waypoint' }
    expect(filter.visible([waypoint])).toEqual([waypoint])
    expect(markerIcon(waypoint)).toBe('builtin:pin')
    expect(markerIcon(marker('b', 'builtin:flag', 0))).toBe('builtin:flag')
    expect(markerIcon(marker('c', 'GolfCartIcon', 0))).toBe('game:GolfCartIcon')
    expect(filter.visible([marker('c', 'game:GolfCartIcon', 102)])).toEqual([])
  })
})

describe('withoutAppPings', () => {
  const ping = (x: number, icon = GAME_PING_ICON): Marker => ({ id: `p${x}`, kind: 'locator', label: 'Ping', icon, position: { x, y: 0, z: 0 } })

  it('drops the copy of a ping the app shows', () => {
    expect(withoutAppPings([ping(0), ping(100)], [{ position: { x: 5, y: 40, z: 0 } }], 1).map((m) => m.id)).toEqual(['p100'])
  })

  it('leaves other markers there alone', () => {
    expect(withoutAppPings([ping(0, 'builtin:bed')], [{ position: { x: 0, y: 0, z: 0 } }], 1)).toHaveLength(1)
  })
})

describe('markerName', () => {
  it('derives a name from the icon', () => {
    expect(markerName(marker('a', 'GolfCartIcon', 0))).toBe('Golf Cart')
    expect(markerName({ ...marker('a', 'RobbyLogo', 0), label: 'Kelvin' })).toBe('Kelvin')
  })
})
