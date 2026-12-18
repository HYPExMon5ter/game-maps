import { describe, expect, it } from 'vitest'
import { Glide } from './glide'
import type { Creature, Vec3, WorldSnapshot } from './protocol'

const at = (x: number): Vec3 => ({ x, y: 0, z: 0 })
const ant = (id: string, x: number): Creature => ({ id, kind: 'hostile', name: 'Ant', position: at(x) })
const world = (over: Partial<WorldSnapshot> = {}): WorldSnapshot => ({ frame: 1, local: null, others: [], ...over })

/** Where the first creature is drawn at `now`. */
const drawn = (glide: Glide, now: number) => glide.at(now)?.creatures?.[0]?.position.x

describe('Glide', () => {
  it('moves over the time it took to hear of the last move', () => {
    const glide = new Glide()
    glide.take(world({ creatures: [ant('a', 0)] }), 0)
    expect(drawn(glide, 50)).toBe(0)
    glide.take(world({ creatures: [ant('a', 1)] }), 100)
    expect(drawn(glide, 100)).toBe(0)
    expect(drawn(glide, 150)).toBe(0.5)
    expect(drawn(glide, 250)).toBe(1)
  })

  it('goes on from where it was drawn when the next move comes early', () => {
    const glide = new Glide()
    glide.take(world({ creatures: [ant('a', 0)] }), 0)
    glide.take(world({ creatures: [ant('a', 1)] }), 100)
    glide.take(world({ creatures: [ant('a', 2)] }), 150)
    expect(drawn(glide, 150)).toBe(0.5)
    expect(drawn(glide, 175)).toBe(1.25)
    expect(drawn(glide, 200)).toBe(2)
  })

  it('does not take long to set off after standing still', () => {
    const glide = new Glide()
    glide.take(world({ creatures: [ant('a', 0)] }), 0)
    glide.take(world({ creatures: [ant('a', 1)] }), 60_000)
    expect(drawn(glide, 60_300)).toBe(1)
  })

  it('follows moves told on their own, and leaves alone who is not listed', () => {
    const glide = new Glide()
    const creatures = [ant('a', 0)]
    glide.take(world({ creatures }), 0)
    glide.take(world({ creatures, moves: [{ id: 'a', position: at(0.1) }, { id: 'gone', position: at(9) }] }), 10)
    expect(drawn(glide, 20)).toBe(0.1)
    expect(glide.at(20)?.creatures).toHaveLength(1)
    // The same list again says nothing new: it has them where they were.
    glide.take(world({ creatures }), 30)
    expect(drawn(glide, 40)).toBe(0.1)
  })

  it('says how long someone is on the way, and gives the same snapshot every frame after', () => {
    const glide = new Glide()
    const creatures = [ant('a', 0)]
    glide.take(world({ creatures }), 0)
    expect(glide.moving(0)).toBe(false)
    glide.take(world({ creatures, moves: [{ id: 'a', position: at(1) }] }), 100)
    expect(glide.moving(150)).toBe(true)
    expect(glide.at(150)).not.toBe(glide.at(160))
    // Where they stopped isn't in the list itself, which only comes again later.
    expect(glide.moving(200)).toBe(false)
    expect(drawn(glide, 200)).toBe(1)
    expect(glide.at(200)).toBe(glide.at(300))
  })

  it('gives the snapshot itself while nobody is on the way', () => {
    const glide = new Glide()
    const first = world({ creatures: [ant('a', 0), ant('b', 5)] })
    glide.take(first, 0)
    expect(glide.at(10)).toBe(first)
    const next = world({ creatures: [ant('a', 1), ant('b', 5)] })
    glide.take(next, 100)
    const between = glide.at(150)!
    expect(between).not.toBe(next)
    expect(between.creatures?.[1]).toBe(next.creatures?.[1])
    expect(glide.at(300)).toBe(next)
  })

  it('starts over in another world, and with someone back from away', () => {
    const glide = new Glide()
    glide.take(world({ creatures: [ant('a', 0)] }), 0)
    glide.take(world({ creatures: [] }), 10)
    glide.take(world({ creatures: [ant('a', 50)] }), 20)
    expect(drawn(glide, 20)).toBe(50)
    glide.take(null, 30)
    expect(glide.at(30)).toBeNull()
  })

  it('moves other players, too', () => {
    const glide = new Glide()
    const friend = (x: number) => [{ id: 'f', name: 'F', color: null, position: at(x), forward: null }]
    glide.take(world({ others: friend(0) }), 0)
    glide.take(world({ others: friend(2) }), 100)
    expect(glide.at(150)?.others[0].position.x).toBe(1)
  })
})
