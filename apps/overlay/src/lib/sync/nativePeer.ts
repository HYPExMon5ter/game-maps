// The browser's RTCPeerConnection, run by the app's backend (`src-tauri/src/rtc.rs`): the
// web view on Linux comes without WebRTC. It has what Trystero and the connection check
// use, with one data channel per connection.

import { Channel, invoke } from '@tauri-apps/api/core'
import { logUiError } from '../errors'
import { ON_LINUX } from '../platform'

/** What to make connections to peers with: the web view's own, or the backend's on Linux. */
export const peerConnection = () => (ON_LINUX ? (NativePeerConnection as unknown as typeof RTCPeerConnection) : RTCPeerConnection)

/** What the backend reports; a message from the peer comes as bytes. */
type BackendEvent =
  | { type: 'candidate' | 'dataChannel'; value: string }
  | { type: 'gatheringState'; value: RTCIceGatheringState }
  | { type: 'iceState'; value: RTCIceConnectionState }
  | { type: 'connectionState'; value: RTCPeerConnectionState }
  | { type: 'channelOpen' | 'channelClosed' }

/** Tells the backend what was read once it adds up to this much, not for every message. */
const READ_REPORT_BYTES = 128 * 1024

type Handler = ((event: never) => void) | null

/** An event target that also calls the `on...` property, like the browser's. */
class Target extends EventTarget {
  protected emit(type: string, fields: object = {}) {
    const event = Object.assign(new Event(type), fields)
    ;(this as unknown as Record<string, Handler | undefined>)[`on${type}`]?.(event as never)
    this.dispatchEvent(event)
  }
}

type DataChannelApi = Pick<RTCDataChannel, 'label' | 'readyState' | 'binaryType' | 'bufferedAmount' | 'bufferedAmountLowThreshold' | 'send' | 'close'>

class NativeDataChannel extends Target implements DataChannelApi {
  readonly label: string
  /** Messages always arrive as these. */
  readonly binaryType = 'arraybuffer'
  bufferedAmountLowThreshold = 0
  onopen: Handler = null
  onmessage: Handler = null
  onclose: Handler = null
  onerror: Handler = null
  onbufferedamountlow: Handler = null

  #readyState: RTCDataChannelState = 'connecting'
  #bufferedAmount = 0
  readonly #deliver: (message: Uint8Array) => Promise<void>
  readonly #end: () => void
  /** Messages go one at a time: the backend could take them in another order otherwise. */
  #sent: Promise<void> = Promise.resolve()

  constructor(label: string, deliver: (message: Uint8Array) => Promise<void>, end: () => void) {
    super()
    this.label = label
    this.#deliver = deliver
    this.#end = end
  }

  get readyState() {
    return this.#readyState
  }

  /** Bytes the backend hasn't taken yet: it takes more as the peer gets what it has. */
  get bufferedAmount() {
    return this.#bufferedAmount
  }

  send(data: string | Blob | ArrayBuffer | ArrayBufferView) {
    if (this.#readyState !== 'open') throw new DOMException('the data channel is not open', 'InvalidStateError')
    if (typeof data === 'string' || data instanceof Blob) throw new TypeError('only bytes can be sent')
    // A copy: it can change before its turn comes.
    const message = ArrayBuffer.isView(data) ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice() : new Uint8Array(data).slice()
    this.#bufferedAmount += message.byteLength
    this.#sent = this.#sent.then(async () => {
      if (this.#readyState !== 'open') return
      try {
        await this.#deliver(message)
      } catch (e) {
        // A message is missing now, and the rest are no use without it.
        if (this.#readyState === 'open') this.emit('error', { error: new Error(String(e)) })
        this.#end()
        return
      }
      const before = this.#bufferedAmount
      this.#bufferedAmount -= message.byteLength
      if (before > this.bufferedAmountLowThreshold && this.#bufferedAmount <= this.bufferedAmountLowThreshold) this.emit('bufferedamountlow')
    })
  }

  /** Ends the connection: this is all there is on it. */
  close() {
    this.#end()
  }

  opened() {
    if (this.#readyState !== 'connecting') return
    this.#readyState = 'open'
    this.emit('open')
  }

  closed() {
    if (this.#readyState === 'closed') return
    this.#readyState = 'closed'
    this.emit('close')
  }

  received(data: ArrayBuffer) {
    if (this.#readyState === 'open') this.emit('message', { data })
  }
}

type PeerConnectionApi = Pick<
  RTCPeerConnection,
  'connectionState' | 'iceConnectionState' | 'iceGatheringState' | 'signalingState' | 'localDescription' | 'remoteDescription' | 'setRemoteDescription' | 'addIceCandidate' | 'close'
>

const command = <T = void>(name: string, args: Record<string, unknown>) => invoke<T>(`plugin:rtc|${name}`, args)

/** The state after setting a description of this type. */
const SIGNALING_STATES = {
  local: { offer: 'have-local-offer', pranswer: 'have-local-pranswer', answer: 'stable', rollback: 'stable' },
  remote: { offer: 'have-remote-offer', pranswer: 'have-remote-pranswer', answer: 'stable', rollback: 'stable' },
} as const

export class NativePeerConnection extends Target implements PeerConnectionApi {
  connectionState: RTCPeerConnectionState = 'new'
  iceConnectionState: RTCIceConnectionState = 'new'
  iceGatheringState: RTCIceGatheringState = 'new'
  signalingState: RTCSignalingState = 'stable'
  localDescription: RTCSessionDescription | null = null
  remoteDescription: RTCSessionDescription | null = null
  onnegotiationneeded: Handler = null
  onicecandidate: Handler = null
  onicegatheringstatechange: Handler = null
  oniceconnectionstatechange: Handler = null
  onconnectionstatechange: Handler = null
  ondatachannel: Handler = null
  ontrack: Handler = null

  #channel: NativeDataChannel | null = null
  /** The backend's name for the connection. */
  readonly #id: Promise<number>
  /** Commands run in order, and what the backend reports waits for the ones before it. */
  #done: Promise<unknown>
  #unreported = 0

  constructor({ iceServers = [] }: RTCConfiguration = {}) {
    super()
    const events = new Channel<BackendEvent | ArrayBuffer>()
    events.onmessage = (event) => void this.#done.then(() => this.#handle(event))
    this.#id = command<number>('open', { stunServers: iceServers.flatMap((s) => s.urls), events })
    this.#done = this.#id.catch((e: unknown) => {
      logUiError(`play together: could not open a connection: ${String(e)}`)
      this.#fail()
    })
  }

  #run<T>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const result = this.#done.then(async () => command<T>(name, { id: await this.#id, ...args }))
    this.#done = result.catch(() => {})
    return result
  }

  #handle(event: BackendEvent | ArrayBuffer) {
    if (this.connectionState === 'closed') return
    if (event instanceof ArrayBuffer) {
      this.#channel?.received(event)
      this.#read(event.byteLength)
      return
    }
    switch (event.type) {
      case 'candidate':
        this.#foundCandidate(event.value)
        break
      case 'gatheringState':
        this.iceGatheringState = event.value
        this.emit('icegatheringstatechange')
        if (event.value === 'complete') this.emit('icecandidate', { candidate: null })
        break
      case 'iceState':
        this.iceConnectionState = event.value
        this.emit('iceconnectionstatechange')
        break
      case 'connectionState':
        // The peer ended it: what's left here goes too.
        if (event.value === 'closed') this.close()
        else this.connectionState = event.value
        this.emit('connectionstatechange')
        break
      case 'dataChannel':
        if (!this.#channel) this.emit('datachannel', { channel: this.#addChannel(event.value) })
        break
      case 'channelOpen':
        this.#channel?.opened()
        break
      case 'channelClosed':
        this.#channel?.closed()
        break
    }
  }

  #foundCandidate(candidate: string) {
    const { localDescription } = this
    if (!localDescription) return
    // There's one section, so its candidates go at the end.
    this.localDescription = { ...localDescription, sdp: `${localDescription.sdp}a=${candidate}\r\n` }
    this.emit('icecandidate', { candidate: { candidate, sdpMid: null, sdpMLineIndex: 0 } })
  }

  /** The backend only sends on so much before it hears that it was read. */
  #read(bytes: number) {
    this.#unreported += bytes
    if (this.#unreported < READ_REPORT_BYTES) return
    const read = this.#unreported
    this.#unreported = 0
    void this.#id.then((id) => command('received', { id, bytes: read })).catch(() => {})
  }

  #fail() {
    if (this.connectionState === 'closed') return
    this.connectionState = 'failed'
    this.emit('connectionstatechange')
  }

  #addChannel(label: string): NativeDataChannel {
    const deliver = async (message: Uint8Array) => {
      const id = await this.#id
      await invoke('plugin:rtc|send', message, { headers: { 'rtc-connection': String(id) } })
    }
    this.#channel = new NativeDataChannel(label, deliver, () => this.close())
    return this.#channel
  }

  createDataChannel(label: string): NativeDataChannel {
    if (this.#channel) throw new DOMException('a connection has one data channel', 'OperationError')
    this.#run('create_data_channel', { label }).catch(() => this.#fail())
    return this.#addChannel(label)
  }

  createOffer(): Promise<RTCSessionDescriptionInit> {
    return this.#run('create_offer')
  }

  async setLocalDescription(description?: RTCLocalSessionDescriptionInit) {
    const given = description?.type ? { type: description.type, sdp: description.sdp ?? '' } : null
    const result = this.#run<RTCSessionDescription>('set_local_description', { description: given }).then((set) => {
      this.localDescription = set.type === 'rollback' ? null : set
      this.signalingState = SIGNALING_STATES.local[set.type]
    })
    this.#done = result.catch(() => {})
    return result
  }

  async setRemoteDescription({ type, sdp = '' }: RTCSessionDescriptionInit) {
    const description = { type, sdp }
    const result = this.#run('set_remote_description', { description }).then(() => {
      this.remoteDescription = type === 'rollback' ? null : (description as RTCSessionDescription)
      this.signalingState = SIGNALING_STATES.remote[type]
    })
    this.#done = result.catch(() => {})
    return result
  }

  async addIceCandidate(candidate?: RTCIceCandidateInit | null) {
    // An empty one says there are no more.
    if (candidate?.candidate) await this.#run('add_ice_candidate', { candidate: candidate.candidate })
  }

  async getStats(): Promise<Map<string, { id: string; type: string }>> {
    const stats = await command<{ id: string; type: string }[]>('get_stats', { id: await this.#id })
    return new Map(stats.map((s) => [s.id, s]))
  }

  close() {
    if (this.connectionState === 'closed') return
    this.connectionState = 'closed'
    this.iceConnectionState = 'closed'
    this.signalingState = 'closed'
    this.#channel?.closed()
    // Not in turn: the commands before it have nothing left to do.
    void this.#id.then((id) => command('close', { id })).catch(() => {})
  }
}
