import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import grounded from '../../../../games/grounded-2/game.json'
import { useSettings } from '../settings/store'
import { useStore } from '../state/store'
import { teleportToWorld } from './actions'
import { backend } from './backend'
import type { GameDefinition } from './game'

const game = grounded as GameDefinition
const bismuth = { x: 1947.14, y: -144.3, z: 1923.25 }

beforeEach(() => {
  vi.spyOn(backend, 'teleport').mockResolvedValue(null)
  vi.spyOn(backend, 'teleportBackSteps').mockResolvedValue(0)
  useStore.setState({
    game, map: game.maps[0], notify: vi.fn(),
    status: { game_id: game.id, state: 'connected', capabilities: { teleport: true, live_location: true, hotkeys: true, other_players: true }, pid: 1, message: null },
    snapshot: {
      frame: 1, world: { id: useStore.getState().world.id, name: null, kind: 'joined' },
      local: { position: { x: 1382, y: 148, z: -1353 }, forward: null, layer: 'surface' }, others: [],
    },
  })
  useSettings.getState().setUi({ teleport: true })
  void teleportToWorld(bismuth, 'surface')
  expect(useStore.getState().travelPrompt?.area).toBe('The Abyss')
  expect(backend.teleport).not.toHaveBeenCalled()
})

afterEach(() => {
  vi.restoreAllMocks()
  useStore.setState(useStore.getInitialState(), true)
  useSettings.setState(useSettings.getInitialState(), true)
})

it('does not act on an old confirmation after reconnecting to the same save', () => {
  const { status, travelPrompt } = useStore.getState()
  useStore.setState({ status: { ...status!, pid: 2 } })
  travelPrompt!.proceed()
  expect(backend.teleport).not.toHaveBeenCalled()
  expect(useStore.getState().notify).toHaveBeenCalledWith('the map changed to another world', 'error')
})

it('checks the current teleport setting after confirmation', () => {
  useSettings.getState().setUi({ teleport: false })
  useStore.getState().travelPrompt!.proceed()
  expect(backend.teleport).not.toHaveBeenCalled()
  expect(useStore.getState().notify).toHaveBeenCalledWith(expect.stringContaining('Teleport is turned off'), 'error')
})

it('sends the confirmed destination to the game for a loaded guest', () => {
  useStore.getState().travelPrompt!.proceed()
  expect(backend.teleport).toHaveBeenCalledExactlyOnceWith({
    kind: 'position', position: { ...bismuth, y: bismuth.y + 0.5 }, snap_to_ground: false, layer: 'surface',
  })
})
