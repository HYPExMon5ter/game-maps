import { describe, expect, it } from 'vitest'
import { mirrorWaypoint, type MirrorInput, type MirrorState } from './gameWaypoint'

const at = (x: number) => ({ x, y: 0, z: 0 })
const none: MirrorState = { world: null, set: null }
const input = (over: Partial<MirrorInput>): MirrorInput => ({ enabled: true, world: 'save:a', target: at(1), targetIsGameWaypoint: false, ...over })

/** Runs inputs through, as the hook does when every action succeeds. */
function run(inputs: Partial<MirrorInput>[], start = none) {
  let state = start
  return inputs.map((i) => {
    const { action, next } = mirrorWaypoint(state, input(i))
    state = next
    return action
  })
}

describe('mirrorWaypoint', () => {
  it('sets the tracked target and clears it when tracking stops', () => {
    expect(run([{}, { target: undefined }])).toEqual([at(1), null])
  })

  it('sends nothing again while the target stays put, and follows it when it moves', () => {
    expect(run([{}, {}, { target: at(1.2) }, { target: at(5) }])).toEqual([at(1), undefined, undefined, at(5)])
  })

  it('never clears a waypoint it did not set', () => {
    expect(run([{ target: undefined }])).toEqual([undefined])
  })

  it('waits for the world, and leaves the old world waypoint alone in a new one', () => {
    // Tracked in A, quit; untracked in the menu; then into B.
    expect(run([{}, { world: null, target: undefined }, { world: 'save:b', target: undefined }])).toEqual([at(1), undefined, undefined])
    // Entering B with a target: set there, without clearing anything first.
    expect(run([{}, { world: 'save:b', target: at(9) }])).toEqual([at(1), at(9)])
  })

  it('clears what it set when the setting goes off, and sends nothing when it comes back with nothing tracked', () => {
    expect(run([{}, { enabled: false }, { enabled: true, target: undefined }])).toEqual([at(1), null, undefined])
  })

  it('leaves the game waypoint be while it is what is tracked', () => {
    expect(run([{}, { targetIsGameWaypoint: true, target: at(1) }, { targetIsGameWaypoint: true, target: undefined }])).toEqual([at(1), undefined, undefined])
  })
})
