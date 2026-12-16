import { beforeEach, expect, test, vi } from 'vitest'

interface Call {
  name: string
  args: unknown
  resolve: (value?: unknown) => void
  reject: (error: unknown) => void
}

const backend = vi.hoisted(() => ({ calls: [] as Call[], tell: (event: unknown): void => void event }))

vi.mock('@tauri-apps/api/core', () => ({
  Channel: class {
    set onmessage(handler: (event: unknown) => void) {
      backend.tell = handler
    }
  },
  invoke: (name: string, args: unknown) =>
    new Promise((resolve, reject) => backend.calls.push({ name: name.replace('plugin:rtc|', ''), args, resolve, reject })),
}))
vi.mock('../errors', () => ({ logUiError: vi.fn() }))

import { NativePeerConnection } from './nativePeer'

/** Lets everything that's ready run. */
const settle = () => new Promise((resolve) => setTimeout(resolve))
const names = () => backend.calls.map((c) => c.name)

/** Answers the oldest command, which has to be `name`. */
async function answer(name: string, value?: unknown) {
  await settle()
  const call = backend.calls.shift()
  expect(call?.name).toBe(name)
  call?.resolve(value)
  await settle()
  return call?.args
}

async function connection(iceServers: RTCIceServer[] = []) {
  const pc = new NativePeerConnection({ iceServers })
  return { pc, opened: await answer('open', 7) }
}

async function openChannel() {
  const { pc } = await connection()
  const channel = pc.createDataChannel('data')
  await answer('create_data_channel')
  backend.tell({ type: 'channelOpen' })
  await settle()
  return { pc, channel }
}

beforeEach(() => {
  backend.calls.length = 0
})

test('opens with the addresses of the STUN servers', async () => {
  const { opened } = await connection([{ urls: 'stun:one' }, { urls: ['stun:two', 'stun:three'] }])
  expect(opened).toMatchObject({ stunServers: ['stun:one', 'stun:two', 'stun:three'] })
})

test('fails when the backend has no connection to give', async () => {
  const pc = new NativePeerConnection()
  const states: string[] = []
  pc.onconnectionstatechange = () => states.push(pc.connectionState)
  backend.calls.shift()?.reject('no network')
  await settle()
  expect(states).toEqual(['failed'])
  await expect(pc.setLocalDescription()).rejects.toBe('no network')
})

test('runs commands in order', async () => {
  const { pc } = await connection()
  pc.createDataChannel('data')
  void pc.setLocalDescription()
  await settle()
  expect(names()).toEqual(['create_data_channel'])
  expect(await answer('create_data_channel')).toEqual({ id: 7, label: 'data' })
  expect(await answer('set_local_description', { type: 'offer', sdp: 'offer\r\n' })).toEqual({ id: 7, description: null })
  expect(pc.signalingState).toBe('have-local-offer')
  void pc.setRemoteDescription({ type: 'answer', sdp: 'answer' })
  await answer('set_remote_description')
  expect(pc.signalingState).toBe('stable')
  expect(pc.remoteDescription?.sdp).toBe('answer')
})

test('candidates wait for their description, and join it', async () => {
  const { pc } = await connection()
  const found: (string | null)[] = []
  pc.addEventListener('icecandidate', (e) => found.push((e as RTCPeerConnectionIceEvent).candidate?.candidate ?? null))
  void pc.setLocalDescription()
  await settle()
  backend.tell({ type: 'candidate', value: 'candidate:1' })
  backend.tell({ type: 'gatheringState', value: 'complete' })
  await settle()
  expect(found).toEqual([])
  await answer('set_local_description', { type: 'offer', sdp: 'offer\r\n' })
  expect(found).toEqual(['candidate:1', null])
  expect(pc.localDescription?.sdp).toBe('offer\r\na=candidate:1\r\n')
  expect(pc.iceGatheringState).toBe('complete')
})

test('a channel from the peer can be listened to before anything arrives on it', async () => {
  const { pc } = await connection()
  const got: unknown[] = []
  pc.ondatachannel = ({ channel }: RTCDataChannelEvent) => {
    channel.onopen = () => got.push(channel.label)
    channel.onmessage = (e) => got.push(new Uint8Array(e.data as ArrayBuffer))
  }
  backend.tell({ type: 'dataChannel', value: 'data' })
  backend.tell({ type: 'channelOpen' })
  backend.tell(new Uint8Array([1, 2]).buffer)
  await settle()
  expect(got).toEqual(['data', new Uint8Array([1, 2])])
})

test('sends one message at a time, and says when there is room again', async () => {
  const { channel } = await openChannel()
  channel.bufferedAmountLowThreshold = 2
  const low = vi.fn()
  channel.addEventListener('bufferedamountlow', low)
  const first = new Uint8Array([1, 2, 3])
  channel.send(first)
  // What was sent doesn't change with it.
  first[0] = 9
  channel.send(new Uint8Array([4, 5]))
  channel.send(new Uint8Array([6]))
  expect(channel.bufferedAmount).toBe(6)
  await settle()
  expect(names()).toEqual(['send'])
  expect(await answer('send')).toEqual(new Uint8Array([1, 2, 3]))
  expect(channel.bufferedAmount).toBe(3)
  expect(low).not.toHaveBeenCalled()
  expect(await answer('send')).toEqual(new Uint8Array([4, 5]))
  expect(low).toHaveBeenCalledOnce()
  await answer('send')
  expect(low).toHaveBeenCalledOnce()
  expect(channel.bufferedAmount).toBe(0)
})

test('a message that gets lost ends the connection', async () => {
  const { pc, channel } = await openChannel()
  const events: string[] = []
  channel.addEventListener('error', () => events.push('error'))
  channel.addEventListener('close', () => events.push('close'))
  channel.send(new Uint8Array([1]))
  channel.send(new Uint8Array([2]))
  await settle()
  backend.calls.shift()?.reject('gone')
  await settle()
  expect(events).toEqual(['error', 'close'])
  expect(pc.connectionState).toBe('closed')
  expect(names()).toEqual(['close'])
})

test('tells the backend what was read, now and then', async () => {
  await openChannel()
  const message = new ArrayBuffer(50 * 1024)
  backend.tell(message)
  backend.tell(message)
  await settle()
  expect(names()).toEqual([])
  backend.tell(message)
  expect(await answer('received')).toEqual({ id: 7, bytes: 150 * 1024 })
})

test('nothing happens after closing', async () => {
  const { pc, channel } = await openChannel()
  const closed = vi.fn()
  const message = vi.fn()
  channel.onclose = closed
  channel.onmessage = message
  pc.close()
  pc.close()
  expect(closed).toHaveBeenCalledOnce()
  expect(channel.readyState).toBe('closed')
  expect(() => channel.send(new Uint8Array([1]))).toThrow('not open')
  backend.tell(new ArrayBuffer(1))
  backend.tell({ type: 'connectionState', value: 'disconnected' })
  expect(await answer('close')).toEqual({ id: 7 })
  expect(names()).toEqual([])
  expect(message).not.toHaveBeenCalled()
  expect(pc.connectionState).toBe('closed')
})

test('the peer closing closes this side too', async () => {
  const { pc, channel } = await openChannel()
  const states: string[] = []
  pc.onconnectionstatechange = () => states.push(pc.connectionState)
  backend.tell({ type: 'connectionState', value: 'closed' })
  await settle()
  expect(states).toEqual(['closed'])
  expect(channel.readyState).toBe('closed')
  await answer('close')
})
