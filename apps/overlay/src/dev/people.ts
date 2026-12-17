// Who is in the made-up game. The names are awkward on purpose: long ones, other alphabets,
// two people called the same.

import type { RemotePlayer, Vec3 } from '../lib/protocol'

const NAMES = [
  'Juniper', 'Old Barnaby', 'Søren', 'Мила', 'Tadpole Tim', 'captain_sprout', 'Maximilian Featherstone-Haugh', 'Alex', 'Alex', '小林さくら',
  'Nokomi', 'Dex', 'Rosalind', 'BeetleJoos', 'Yusuf', 'Émilie', 'Grandpa Moth', '陈晓雨', 'Tobias', 'Kasia W.',
  'mr.pebbles', 'Valentina', 'Big Hank', 'Ingrid', 'xX_AntSlayer_Xx', 'João Pedro', 'Thimble', 'Wren', 'Дмитрий', 'Cosmo',
  'Hazel', 'Little Foot', 'Priya', '민준', 'Otis', 'Fern & Co', 'Lumi', 'Bram', 'Odette',
]
const COLORS: [number, number, number][] = [[255, 129, 38], [110, 193, 255], [185, 138, 94], [198, 209, 58], [90, 103, 216], [197, 155, 255], [127, 143, 63], [132, 151, 163], [255, 179, 0], [154, 107, 255], [47, 174, 90]]

export interface MadeUp extends RemotePlayer {
  /** Where they wander about. */
  home: Vec3
  usesApp: boolean
}

/** The same people at the same spots every time, in small groups around `center`. */
export function makePeople(count: number, center: Vec3, app: 'some' | 'all' | 'none'): MadeUp[] {
  return NAMES.slice(0, count).map((name, i) => {
    const group = Math.floor(i / 5)
    const away = 60 + group * 130
    const home = {
      x: center.x + Math.cos(group * 2.4) * away + Math.cos(i * 1.9) * 18,
      y: center.y,
      z: center.z + Math.sin(group * 2.4) * away + Math.sin(i * 1.9) * 18,
    }
    return { id: `p${i}`, name, color: COLORS[i % COLORS.length], position: home, forward: { x: 0, y: 0, z: 1 }, home, usesApp: app === 'all' || (app === 'some' && i % 2 === 0) }
  })
}

/** A slow stroll around `home`, different for each `nth`. */
export function stroll(home: Vec3, seconds: number, nth: number): { position: Vec3; forward: Vec3 } {
  const angle = seconds / 9 + nth
  return {
    position: { x: home.x + Math.cos(angle) * 3, y: home.y, z: home.z + Math.sin(angle) * 3 },
    forward: { x: -Math.sin(angle), y: 0, z: Math.cos(angle) },
  }
}
