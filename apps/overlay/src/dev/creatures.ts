// What lives around the player in the made-up game: of each game's own kinds, so they have
// the pictures of its map pack. Enshrouded's pack has none.

import type { Creature, CreatureKind, Vec3 } from '../lib/protocol'
import { stroll } from './people'

type Kind = [kind: CreatureKind, name: string, species?: string]

const KINDS: Record<string, Kind[]> = {
  'sons-of-the-forest': [['hostile', 'Carl'], ['animal', 'Deer'], ['friendly', 'Virginia'], ['hostile', 'Fingers'], ['hostile', 'MuddyFemale'], ['animal', 'Squirrel']],
  'grounded-2': [['hostile', 'Wolf Spider', '18'], ['animal', 'Aphid', '7'], ['friendly', 'Red Soldier Ant', '9'], ['hostile', 'Orb Weaver', '17'], ['hostile', 'Ladybird Larva', '26'], ['animal', 'Weevil', '15']],
  valheim: [['hostile', 'Greydwarf', 'enemy_greydwarf'], ['animal', 'Deer', 'enemy_deer'], ['friendly', 'Boar', 'enemy_boar'], ['hostile', 'Troll', 'enemy_troll']],
  'the-long-dark': [['hostile', 'Wolf'], ['animal', 'Deer'], ['animal', 'Rabbit'], ['hostile', 'Bear'], ['animal', 'Ptarmigan'], ['hostile', 'Moose']],
  sunkenland: [['hostile', 'Pirate'], ['hostile', 'Oceanic'], ['hostile', 'Marauder'], ['hostile', 'Pirate'], ['animal', 'Boar'], ['hostile', 'Oceanic']],
}
/** Any other game: a name no pack has a picture of, too. */
const OTHERS: Kind[] = [['hostile', 'Shroud Wolf'], ['animal', 'Boar'], ['friendly', 'Freya'], ['hostile', 'Hammerhead shark']]

/** `count` creatures wandering around `center`: the first ones close by, all around. */
export function makeCreatures(game: string, count: number, center: Vec3, seconds: number): Creature[] {
  const kinds = KINDS[game] ?? OTHERS
  return Array.from({ length: count }, (_, i) => {
    const [kind, name, species] = kinds[i % kinds.length]
    const angle = i * 2.4 + 0.3
    const away = 12 + i * 3
    const home = { x: center.x + Math.sin(angle) * away, y: center.y, z: center.z + Math.cos(angle) * away }
    return { id: `c${i}`, kind, name, species, position: stroll(home, seconds, i).position }
  })
}
