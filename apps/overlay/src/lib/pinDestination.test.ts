import { afterEach, beforeEach, expect, it } from 'vitest'
import tld from '../../../../games/the-long-dark/game.json'
import { useStore } from '../state/store'
import { pinDestination } from './actions'
import type { GameDefinition, Pin } from './game'

const game = tld as GameDefinition

beforeEach(() => useStore.setState({ game, map: game.maps[0] }))
afterEach(() => useStore.setState(useStore.getInitialState(), true))

// Crash Mountain's ground reaches under Ash Canyon's part of the island: a pin there is in
// Crash Mountain, whichever region the map shows around it.
const crate: Pin = { id: 'container:CrashMountainRegion:cargo-crate@1745,1556', category: 'container', name: 'Cargo Crate', position: { x: 4133, y: 210, z: 3790 }, layer: 'surface' }

it('sends the scene a pin belongs to with its teleport', async () => {
  expect(await pinDestination(crate).target()).toMatchObject({ kind: 'position', scene: 'CrashMountainRegion' })
})

it('sends no scene for a pin of the player’s own', async () => {
  const own = { ...crate, id: 'custom:1:2', custom: true }
  expect(await pinDestination(own).target()).not.toHaveProperty('scene', expect.anything())
})
