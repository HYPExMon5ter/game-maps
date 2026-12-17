import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selectLanguage } from '../../i18n'
import { pinDescription, pinName } from '../../i18n/pins'
import { withGameSettings } from '../../settings/model'
import { useSettings } from '../../settings/store'
import { EMPTY_USER_DATA, useStore } from '../../state/store'
import { movePlayers, travelTo } from '../actions'
import type { GameDefinition, GameMap, Pin } from '../game'
import type { SyncMessage } from './messages'
import type { SyncRoom } from './room'
import { acceptLatestRequest, acceptRequest, announce, attachRoom, bringToMe, cancelTeleport, dismissAllRequests, dismissLatestRequest, expire, handlers, hasSyncNotice, NOTICE_MS, PING_MS, sendPing, sharedTargetName, shareTeleport, shareTrack, takeHeldProgress, TELEPORT_COUNTDOWN_MS, useSyncStore } from './sync'
import { setTrusted } from './trust'

vi.mock('../actions', async (original) => ({ ...(await original<typeof import('../actions')>()), travelTo: vi.fn(), movePlayers: vi.fn() }))

const at = { x: 1, y: 2, z: 3 }

/** A room that records what it sends. */
function fakeRoom() {
  const sent: { message: SyncMessage; to?: string }[] = []
  const room: SyncRoom = { send: (message, to) => void sent.push({ message, to }), leave: async () => {}, probe: async () => ({ route: null, ms: null }) }
  return { room, sent }
}

function ready(peerId: string, name: string) {
  handlers.onPeerJoin(peerId)
  handlers.onMessage(peerId, { type: 'hello', version: 1, name })
}

describe('sync', () => {
  let sent: ReturnType<typeof fakeRoom>['sent']
  beforeEach(() => {
    const fake = fakeRoom()
    sent = fake.sent
    useSyncStore.setState({ requests: [], pings: [], notices: [], report: null })
    attachRoom(fake.room, 'lobby:1')
    useStore.setState({ tracked: null, friendPins: [], user: EMPTY_USER_DATA })
  })

  it('greets peers and sends them the shared pins', () => {
    useStore.setState({
      user: {
        ...EMPTY_USER_DATA,
        customPins: [
          { id: 'c1', category: 'custom', name: 'Base', position: at, custom: true, shared: true },
          { id: 'c2', category: 'custom', name: 'Secret', position: at, custom: true },
        ],
      },
    })
    handlers.onPeerJoin('p1')
    expect(sent.map((s) => [s.message.type, s.to])).toEqual([
      ['hello', 'p1'],
      ['pins', 'p1'],
    ])
    const pins = sent[1].message.type === 'pins' ? sent[1].message.pins : []
    expect(pins.map((p) => p.name)).toEqual(['Base'])
  })

  it('ignores peers until they say hello on the same version', () => {
    handlers.onPeerJoin('p1')
    handlers.onMessage('p1', { type: 'ping', position: at, layer: 'surface' })
    expect(useSyncStore.getState().pings).toEqual([])
    handlers.onMessage('p1', { type: 'hello', version: 99, name: 'Future' })
    handlers.onMessage('p1', { type: 'ping', position: at, layer: 'surface' })
    expect(useSyncStore.getState().pings).toEqual([])
  })

  it('shows friends’ pins while they are connected', () => {
    ready('p1', 'Ana')
    handlers.onMessage('p1', { type: 'pins', pins: [{ id: 'c1', name: 'Base', position: at, layer: 'surface', category: 'custom' }] })
    expect(useStore.getState().friendPins.map((p) => p.id)).toEqual(['friend:p1:c1'])
    handlers.onPeerLeave('p1')
    expect(useStore.getState().friendPins).toEqual([])
  })

  it('localizes shared map items for the recipient and preserves player text', async () => {
    const gamePins = useStore.getState().gamePins
    const target = { name: 'Pinecone Piece', pinId: 'tree', position: at, layer: 'surface' } as const
    try {
      await selectLanguage('ru')
      useStore.setState({ gamePins: [{ id: 'tree', category: 'resource', name: target.name, position: at }] })
      ready('p1', 'Base')
      expect(useSyncStore.getState().notices[0].text).toContain('Base тоже')
      handlers.onMessage('p1', { type: 'pins', pins: [{ id: 'home', category: 'custom', name: 'Base', description: 'Track', position: at, layer: 'surface' }] })
      const [friend] = useStore.getState().friendPins
      expect(pinName(friend)).toBe('Base')
      expect(pinDescription(friend)).toBe('Автор метки — Base\nTrack')
      expect(sharedTargetName(target)).toBe('Кусок шишки')
      expect(sharedTargetName({ ...target, pinId: 'absent' })).toBe('Pinecone Piece')
      handlers.onMessage('p1', { type: 'track', target })
      expect(acceptLatestRequest()).toBe(true)
      expect(useSyncStore.getState().notices.at(-1)?.text).toContain('Кусок шишки')
      await selectLanguage('en')
      expect(pinDescription(friend)).toBe('Shared by Base\nTrack')
    } finally {
      await selectLanguage('en', null)
      useStore.setState({ gamePins })
    }
  })

  it('turns an accepted track request into tracking', () => {
    ready('p1', 'Ana')
    handlers.onMessage('p1', { type: 'track', target: { name: 'Shovel', position: at, layer: 'caves', pinId: 'not-on-this-map' } })
    const [request] = useSyncStore.getState().requests
    expect(request.from).toBe('Ana')
    acceptRequest(request.id)
    expect(useStore.getState().tracked).toEqual({ kind: 'point', name: 'Shovel', position: at, layer: 'caves' })
    expect(useSyncStore.getState().requests).toEqual([])
  })

  it('sends pings and track requests only when someone is there', () => {
    shareTrack({ name: 'Shovel', position: at, layer: 'surface' })
    expect(sent).toEqual([])
    ready('p1', 'Ana')
    sent.length = 0
    shareTrack({ name: 'Shovel', position: at, layer: 'surface' })
    sendPing(at, 'surface')
    expect(sent.map((s) => s.message.type)).toEqual(['track', 'ping'])
    expect(useSyncStore.getState().pings.map((p) => p.from)).toEqual([null])
  })

  it('lets pings fade after a while', () => {
    sendPing(at, 'surface')
    expire(Date.now() + PING_MS + 1)
    expect(useSyncStore.getState().pings).toEqual([])
  })

  it('keeps a peer ready when its hello arrives before the join event', () => {
    handlers.onMessage('p1', { type: 'hello', version: 1, name: 'Ana' })
    handlers.onPeerJoin('p1')
    expect(useSyncStore.getState().peers.p1).toMatchObject({ name: 'Ana', ready: true })
  })

  it('tells the player who connected, for showing over the game', () => {
    ready('p1', 'Ana')
    expect(useSyncStore.getState().notices.map((n) => n.text)).toEqual(['Ana is using Game Maps with you'])
  })

  it('tells the player about pins friends newly share, once', () => {
    const base = { id: 'c1', name: 'Base', position: at, layer: 'surface', category: 'custom' } as const
    const mine = { ...base, id: 'c2', name: 'Mine' }
    ready('p1', 'Ana')
    useSyncStore.setState({ notices: [] })
    handlers.onMessage('p1', { type: 'pins', pins: [] })
    expect(useSyncStore.getState().notices).toEqual([])
    handlers.onMessage('p1', { type: 'pins', pins: [base] })
    handlers.onMessage('p1', { type: 'pins', pins: [base] })
    expect(useSyncStore.getState().notices.map((n) => n.text)).toEqual(['Ana shared Base'])
    useSyncStore.setState({ notices: [] })
    handlers.onMessage('p1', { type: 'pins', pins: [base, mine, { ...mine, id: 'c3' }] })
    expect(useSyncStore.getState().notices.map((n) => n.text)).toEqual(['Ana shared 2 pins'])
  })

  it('leaves found items alone unless sharing progress', () => {
    ready('p1', 'Ana')
    handlers.onMessage('p1', { type: 'found', ids: ['a'] })
    expect(useStore.getState().user.found).toEqual([])
  })

  it('adds friends’ found items when sharing progress', () => {
    useStore.setState({ game: { id: 'g' } as GameDefinition, gamePins: [{ id: 'a' }, { id: 'b' }] as Pin[] })
    useSettings.setState({ ui: withGameSettings(useSettings.getState().ui, 'g', { shareProgress: true }) })
    ready('p1', 'Ana')
    handlers.onMessage('p1', { type: 'found', ids: ['a', 'b', 'not-on-this-map'] })
    expect(useStore.getState().user.found).toEqual(['a', 'b'])
    useStore.setState({ gamePins: [] })
    useSettings.setState({ ui: withGameSettings(useSettings.getState().ui, 'g', { shareProgress: false }) })
  })

  it('keeps friends’ progress out of a world the map is still leaving', () => {
    const inGame = (id: string) => ({ frame: 0, local: null, others: [], world: { id, name: null, kind: 'joined' as const } })
    useStore.setState({ game: { id: 'g' } as GameDefinition, gamePins: [{ id: 'a' }] as Pin[], snapshot: inGame('the-next-world') })
    useSettings.setState({ ui: withGameSettings(useSettings.getState().ui, 'g', { shareProgress: true }) })
    ready('p1', 'Ana')
    handlers.onMessage('p1', { type: 'found', ids: ['a'] })
    expect(useStore.getState().user.found).toEqual([])
    takeHeldProgress()
    expect(useStore.getState().user.found).toEqual([])
    // The map has caught up with the game: what the friend sent meanwhile isn't lost
    // (they only send it all once).
    useStore.setState({ snapshot: inGame(useStore.getState().world.id) })
    takeHeldProgress()
    expect(useStore.getState().user.found).toEqual(['a'])
    useStore.setState({ gamePins: [], snapshot: null })
    useSettings.setState({ ui: withGameSettings(useSettings.getState().ui, 'g', { shareProgress: false }) })
  })

  it('sends what was found to a friend who connects, when sharing progress', () => {
    useStore.setState({ game: { id: 'g' } as GameDefinition, user: { ...EMPTY_USER_DATA, found: ['a'] } })
    useSettings.setState({ ui: withGameSettings(useSettings.getState().ui, 'g', { shareProgress: true }) })
    ready('p1', 'Ana')
    expect(sent.at(-1)).toEqual({ message: { type: 'found', ids: ['a'] }, to: 'p1' })
    useSettings.setState({ ui: withGameSettings(useSettings.getState().ui, 'g', { shareProgress: false }) })
  })

  it('accepts the newest request with the accept key', () => {
    ready('p1', 'Ana')
    expect(acceptLatestRequest()).toBe(false)
    handlers.onMessage('p1', { type: 'track', target: { name: 'Shovel', position: at, layer: 'surface' } })
    expect(acceptLatestRequest()).toBe(true)
    expect(useStore.getState().tracked).toMatchObject({ kind: 'point', name: 'Shovel' })
    expect(useSyncStore.getState().requests).toEqual([])
  })

  it('lets notices fade but keeps a track request waiting', () => {
    ready('p1', 'Ana')
    handlers.onMessage('p1', { type: 'track', target: { name: 'Shovel', position: at, layer: 'surface' } })
    expire(Date.now() + NOTICE_MS + 1)
    expect(useSyncStore.getState().notices).toEqual([])
    expect(useSyncStore.getState().requests).toHaveLength(1)
  })
})

describe('teleporting each other', () => {
  const target = { name: 'Shovel', position: at, layer: 'surface' } as const
  let sent: ReturnType<typeof fakeRoom>['sent']
  const requests = () => useSyncStore.getState().requests

  beforeEach(() => {
    vi.useFakeTimers()
    vi.mocked(travelTo).mockClear()
    vi.mocked(movePlayers).mockClear()
    const fake = fakeRoom()
    sent = fake.sent
    useSyncStore.setState({ requests: [], pings: [], notices: [], report: null })
    attachRoom(fake.room, 'lobby:1')
    const local = { position: at, layer: 'surface' }
    useStore.setState({
      tracked: null,
      travelPrompt: null,
      game: { id: 'grounded-2', categories: [] } as unknown as GameDefinition,
      map: { projection: { east: 'x', north: 'z', up: 'y' } } as unknown as GameMap,
      status: { state: 'connected', game_id: 'grounded-2', capabilities: { teleport: true } } as never,
      snapshot: { local, others: [{ id: 'live-ana', name: 'Ana', position: at }] } as never,
    })
    useSettings.getState().setUi({ teleport: true, trustedPlayers: [] })
    handlers.onPeerJoin('p1')
    handlers.onMessage('p1', { type: 'hello', version: 1, name: 'Ana', player: 'ana-id', teleports: true })
  })
  afterEach(() => {
    vi.useRealTimers()
    useStore.setState({ game: null, map: null, status: null, snapshot: null })
    useSettings.getState().setUi({ trustedPlayers: [] })
  })

  it('asks first, and waits for the answer', () => {
    handlers.onMessage('p1', { type: 'teleport', target })
    vi.advanceTimersByTime(TELEPORT_COUNTDOWN_MS * 2)
    expect(travelTo).not.toHaveBeenCalled()
    expect(requests()).toMatchObject([{ kind: 'teleport', from: 'Ana' }])
    expect(requests()[0].goesAt).toBeUndefined()
    acceptLatestRequest()
    expect(travelTo).toHaveBeenCalledTimes(1)
    expect(requests()).toEqual([])
  })

  it('counts down when it comes from someone always accepted', () => {
    setTrusted({ id: 'ana-id', name: 'Ana' }, true)
    handlers.onMessage('p1', { type: 'teleport', target, toSender: true })
    vi.advanceTimersByTime(TELEPORT_COUNTDOWN_MS - 1)
    expect(travelTo).not.toHaveBeenCalled()
    // To where Ana is by now, not where Ana was on asking.
    const now = { x: 40, y: 2, z: 3 }
    useStore.setState({ snapshot: { ...useStore.getState().snapshot!, others: [{ id: 'live-ana', name: 'Ana', position: now }] } as never })
    vi.advanceTimersByTime(1)
    expect(travelTo).toHaveBeenCalledWith(expect.objectContaining({ name: 'Ana', position: now }))
    expect(requests()).toEqual([])
  })

  it('goes once when told to go now', () => {
    setTrusted({ id: 'ana-id', name: 'Ana' }, true)
    handlers.onMessage('p1', { type: 'teleport', target })
    acceptLatestRequest()
    vi.advanceTimersByTime(TELEPORT_COUNTDOWN_MS)
    expect(travelTo).toHaveBeenCalledTimes(1)
  })

  it('stops the countdown with the cancel key, whatever was asked since', () => {
    setTrusted({ id: 'ana-id', name: 'Ana' }, true)
    handlers.onMessage('p1', { type: 'teleport', target })
    ready('p2', 'Bo')
    handlers.onMessage('p2', { type: 'track', target })
    dismissLatestRequest()
    vi.advanceTimersByTime(TELEPORT_COUNTDOWN_MS)
    expect(travelTo).not.toHaveBeenCalled()
    expect(requests()).toMatchObject([{ kind: 'track', from: 'Bo' }])
  })

  it('can be cancelled, and does not outlive the session', () => {
    setTrusted({ id: 'ana-id', name: 'Ana' }, true)
    handlers.onMessage('p1', { type: 'teleport', target })
    expect(dismissLatestRequest()).toBe(true)
    handlers.onMessage('p1', { type: 'teleport', target })
    attachRoom(fakeRoom().room, 'lobby:2')
    vi.advanceTimersByTime(TELEPORT_COUNTDOWN_MS)
    expect(travelTo).not.toHaveBeenCalled()
    expect(requests()).toEqual([])
  })

  it('asks before going somewhere dangerous, whoever sends it', () => {
    setTrusted({ id: 'ana-id', name: 'Ana' }, true)
    const area = { name: 'Abyss', minEast: 0, maxEast: 10, minNorth: 0, maxNorth: 10, travelWarning: 'Deadly' }
    useStore.setState({
      map: { projection: { east: 'x', north: 'z', up: 'y' }, areas: [area] } as unknown as GameMap,
      snapshot: { local: { position: { x: 50, y: 0, z: 50 }, layer: 'surface' }, others: [] } as never,
    })
    handlers.onMessage('p1', { type: 'teleport', target })
    expect(requests()[0].goesAt).toBeUndefined()
  })

  it('says so instead of asking when this player cannot teleport', () => {
    useSettings.getState().setUi({ teleport: false })
    handlers.onMessage('p1', { type: 'teleport', target })
    expect(requests()).toEqual([])
    expect(useSyncStore.getState().notices.at(-1)?.kind).toBe('failed')
  })

  it('tracks right away for someone always accepted', () => {
    setTrusted({ id: 'ana-id', name: 'Ana' }, true)
    handlers.onMessage('p1', { type: 'track', target })
    expect(requests()).toEqual([])
    expect(useStore.getState().tracked).toMatchObject({ kind: 'point', name: 'Shovel' })
  })

  it('does not trust someone else with the same name', () => {
    setTrusted({ id: 'other-id', name: 'Ana' }, true)
    handlers.onMessage('p1', { type: 'track', target })
    expect(requests()).toHaveLength(1)
  })

  it('asks only players whose app knows how', () => {
    ready('p2', 'Old')
    sent.length = 0
    bringToMe()
    expect(sent).toMatchObject([{ to: 'p1', message: { type: 'teleport', toSender: true } }])
    sent.length = 0
    shareTeleport(target, { peerId: 'p2' })
    expect(sent).toEqual([])
  })

  describe('moving someone without the app for a friend', () => {
    const bo = { id: 'live-bo', name: 'Bo', position: at }
    const play = (move_players: string, kind: string, others: object[] = [{ id: 'live-ana', name: 'Ana', position: at }, bo]) =>
      useStore.setState({
        status: { state: 'connected', game_id: 'grounded-2', capabilities: { teleport: true, move_players } } as never,
        snapshot: { local: { position: at, layer: 'surface' }, world: { id: useStore.getState().world.id, name: null, kind }, others } as never,
      })

    it('tells friends whether this game can', () => {
      const moves = () => sent.map((s) => s.message.type === 'hello' && s.message.moves).at(-2)
      play('host', 'hosted')
      handlers.onPeerJoin('p2')
      expect(moves()).toBe(true)
      play('host', 'joined')
      handlers.onPeerJoin('p3')
      expect(moves()).toBe(false)
      play('anyone', 'joined')
      handlers.onPeerJoin('p4')
      expect(moves()).toBe(true)
    })

    it('moves them to the one who asked, at once', () => {
      play('host', 'hosted')
      handlers.onMessage('p1', { type: 'move', players: ['Bo'], target, toSender: true })
      expect(movePlayers).toHaveBeenCalledExactlyOnceWith([bo], expect.objectContaining({ name: 'Ana' }))
      expect(requests()).toEqual([])
      expect(useSyncStore.getState().notices.at(-1)?.text).toBe('Ana is teleporting Bo')
    })

    it('does not where it cannot, for someone it cannot tell apart, or for a friend with the app', () => {
      play('host', 'joined')
      handlers.onMessage('p1', { type: 'move', players: ['Bo'], target })
      play('host', 'hosted', [bo, { ...bo, id: 'other-bo' }])
      handlers.onMessage('p1', { type: 'move', players: ['Bo'], target })
      play('host', 'hosted')
      useSettings.getState().setUi({ teleport: false })
      handlers.onMessage('p1', { type: 'move', players: ['Bo'], target })
      useSettings.getState().setUi({ teleport: true })
      handlers.onMessage('p2', { type: 'hello', version: 1, name: 'Bo', teleports: true })
      handlers.onMessage('p1', { type: 'move', players: ['Bo'], target })
      expect(movePlayers).not.toHaveBeenCalled()
      expect(useSyncStore.getState().notices.at(-1)?.kind).toBe('failed')
    })
  })
})

describe('answers to a teleport', () => {
  let sent: ReturnType<typeof fakeRoom>['sent']
  const target = { name: 'Camp', position: at, layer: 'surface' } as const
  const asks = (peerId: string, ask: string) => handlers.onMessage(peerId, { type: 'teleport', target, ask })
  const answers = () => sent.flatMap(({ message, to }) => (message.type === 'answer' ? [[to, message.ask, message.answer]] : []))

  beforeEach(() => {
    const fake = fakeRoom()
    sent = fake.sent
    useSyncStore.setState({ requests: [], answers: {} })
    attachRoom(fake.room, 'lobby:1')
    useSettings.getState().setUi({ teleport: true, trustedPlayers: [] })
    useStore.setState({
      game: { id: 'a', categories: [] } as unknown as GameDefinition,
      map: { projection: { east: 'x', north: 'z', up: 'y' } } as unknown as GameMap,
      status: { game_id: 'a', state: 'connected', capabilities: { teleport: true, live_location: true, hotkeys: true, other_players: true }, pid: 1, message: null },
      snapshot: { frame: 1, local: { position: at, forward: null, layer: 'surface' }, others: [] },
    })
    ready('p1', 'Ana')
    ready('p2', 'Bo')
  })
  afterEach(() => useStore.setState({ game: null, map: null, status: null, snapshot: null }))

  it('says yes and no to whoever asked', () => {
    asks('p1', 'a1')
    asks('p2', 'b1')
    // The oldest first: a new request is never answered by a key meant for the last.
    dismissLatestRequest()
    acceptLatestRequest()
    expect(answers()).toEqual([['p1', 'a1', 'no'], ['p2', 'b1', 'yes']])
  })

  it('says no to everyone at once', () => {
    asks('p1', 'a1')
    asks('p2', 'b1')
    dismissAllRequests()
    expect(answers()).toEqual([['p1', 'a1', 'no'], ['p2', 'b1', 'no']])
    expect(useSyncStore.getState().requests).toEqual([])
  })

  it("says so when teleports are off", () => {
    useSettings.getState().setUi({ teleport: false })
    asks('p1', 'a1')
    expect(answers()).toEqual([['p1', 'a1', 'cant']])
  })

  it('forgets a request that was taken back, by the one who made it', () => {
    asks('p1', 'a1')
    handlers.onMessage('p2', { type: 'cancel', ask: 'a1' })
    expect(useSyncStore.getState().requests).toHaveLength(1)
    handlers.onMessage('p1', { type: 'cancel', ask: 'a1' })
    expect(useSyncStore.getState().requests).toEqual([])
  })

  it('keeps answers to what this app asked only', () => {
    shareTeleport(target, { peerId: 'p1', ask: 'mine' })
    handlers.onMessage('p1', { type: 'answer', ask: 'mine', answer: 'yes' })
    handlers.onMessage('p1', { type: 'answer', ask: 'other', answer: 'yes' })
    expect(useSyncStore.getState().answers).toEqual({ mine: 'yes' })
    cancelTeleport('p1', 'mine')
    expect(useSyncStore.getState().answers).toEqual({})
    expect(sent.at(-1)).toEqual({ message: { type: 'cancel', ask: 'mine' }, to: 'p1' })
  })
})

describe('hasSyncNotice', () => {
  const target = { name: 'Shovel', position: at, layer: 'surface' } as const

  it('is true while a track request or notice waits to be seen', () => {
    expect(hasSyncNotice({ requests: [], notices: [] })).toBe(false)
    expect(hasSyncNotice({ requests: [{ id: 1, kind: 'track', peerId: 'a', from: 'Ana', target, at: 0 }], notices: [] })).toBe(true)
    expect(hasSyncNotice({ requests: [], notices: [{ id: 1, text: 'Hi', kind: 'done', at: 0 }] })).toBe(true)
  })
})

describe('announce', () => {
  beforeEach(() => useSyncStore.setState({ notices: [] }))

  it('keeps what the notice is about, for its icon', () => {
    announce('Bag recovered', 'bag')
    expect(useSyncStore.getState().notices.map((n) => n.kind)).toEqual(['bag'])
    expect(useStore.getState().toast).toMatchObject({ text: 'Bag recovered', tone: 'info' })
  })

  it('shows a failure as an error on the map too', () => {
    announce('Teleport back failed', 'failed')
    expect(useStore.getState().toast).toMatchObject({ text: 'Teleport back failed', tone: 'error' })
  })
})
