import { describe, expect, it } from 'vitest'
import { mirrorWaypoint, type MirrorInput, type MirrorState } from './gameWaypoint'

const at = (x: number) => ({ x, y: 0, z: 0 })
const none: MirrorState = { world: null, set: null }
let clock = 0
const input = (over: Partial<MirrorInput>): MirrorInput => ({ enabled: true, world: 'save:a', target: at(1), targetIsGameWaypoint: false, now: (clock += 10_000), ...over })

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

  it('sends nothing again while the target stays put, and follows it when it moves far enough', () => {
    expect(run([{}, {}, { target: at(10) }, { target: at(30) }])).toEqual([at(1), undefined, undefined, at(30)])
  })

  it('follows a moving target no more often than every few seconds', () => {
    let state: MirrorState = none
    const step = (x: number, now: number) => {
      const r = mirrorWaypoint(state, input({ target: at(x), now }))
      state = r.next
      return r
    }
    expect(step(0, 0).action).toEqual(at(0))
    const soon = step(40, 1000)
    expect(soon.action).toBeUndefined()
    expect(soon.wait).toBe(2000)
    expect(step(40, 3000).action).toEqual(at(40))
  })

  it('sets another target at once, however near', () => {
    let state: MirrorState = none
    state = mirrorWaypoint(state, input({ target: at(0), key: 'pin:a', now: 0 })).next
    expect(mirrorWaypoint(state, input({ target: at(3), key: 'pin:b', now: 500 })).action).toEqual(at(3))
  })

  it('never clears a waypoint it did not set', () => {
    expect(run([{ target: undefined }])).toEqual([undefined])
  })

  it('waits for the world, and leaves the old world waypoint alone in a new one', () => {
    // Tracked in A, quit; untracked in the menu; then into B.
    expect(run([{}, { world: null, target: undefined }, { world: 'save:b', target: undefined }])).toEqual([at(1), undefined, undefined])
    // Entering B with a target: set there, without clearing anything first.
    expect(run([{}, { world: 'save:b', target: at(90) }])).toEqual([at(1), at(90)])
  })

  it('clears what it set when the setting goes off, and sends nothing when it comes back with nothing tracked', () => {
    expect(run([{}, { enabled: false }, { enabled: true, target: undefined }])).toEqual([at(1), null, undefined])
  })

  it('leaves the game waypoint be while it is what is tracked', () => {
    expect(run([{}, { targetIsGameWaypoint: true, target: at(1) }, { targetIsGameWaypoint: true, target: undefined }])).toEqual([at(1), undefined, undefined])
  })
})
