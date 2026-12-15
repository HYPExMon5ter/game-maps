import { describe, expect, it } from 'vitest'
import { pinPreview, type Pin } from './game'

const pin: Pin = { id: '1', name: 'Test', category: 'landmark', position: { x: 2, y: 5, z: 1 } }

describe('selected pin pictures', () => {
  it('uses the original inspection photo in preference to a small map symbol', () => {
    expect(pinPreview('a', { ...pin, photo: 'POI_Ranger', icon: 'game:T_UI_MapMarker_FieldStation' })).toEqual({
      url: 'http://gamemaps.localhost/games/a/previews/POI_Ranger.webp', photo: true,
    })
  })

  it('shows available inventory images without repeating generic map symbols', () => {
    expect(pinPreview('a', { ...pin, icon: 'game:item-ICO_Leaf' })).toEqual({
      url: 'http://gamemaps.localhost/games/a/icons/game/item-ICO_Leaf.png', photo: false,
    })
    expect(pinPreview('sons-of-the-forest', { ...pin, icon: 'game:ActionCamIcon' })?.photo).toBe(false)
    for (const icon of [undefined, 'builtin:cave', 'game:T_UI_MapMarker_POI', 'game:Island']) {
      expect(pinPreview('a', { ...pin, icon })).toBeNull()
    }
  })

  it('never opens arbitrary paths or URLs from photos and imported pins', () => {
    for (const photo of ['.', '../secrets', 'a\\b', 'https://host/foo', 'file.png', '%2F']) {
      expect(pinPreview('a', { ...pin, photo })).toBeNull()
      expect(pinPreview('a', { ...pin, icon: 'game:item-' + photo })).toBeNull()
    }
    for (const source of [{ custom: true }, { shared: true }]) {
      expect(pinPreview('a', { ...pin, photo: 'POI_Ranger', ...source })).toBeNull()
    }
  })
})
