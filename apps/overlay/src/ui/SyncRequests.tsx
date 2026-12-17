import { Backpack, Check, MapPin, Navigation, Skull, Timer, Users, X, Zap, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { t } from '../i18n'
import { formatDistance } from '../lib/compass'
import { hotkeyLabel } from '../lib/keys'
import { findMover } from '../lib/movers'
import { usePeople } from '../lib/party/people'
import type { Hotkey } from '../lib/protocol'
import { useGameMode } from '../lib/screen'
import { acceptRequest, dismissAllRequests, dismissRequest, hasSyncNotice, keyRequest, requestText, useSyncStore, type NoticeKind, type SyncRequest } from '../lib/sync/sync'
import { setTrusted } from '../lib/sync/trust'
import { useTouch } from '../lib/touch'
import { useHudScale } from '../lib/uiScale'
import { useSettings } from '../settings/store'
import { useStore } from '../state/store'
import { Button, Kbd } from './controls'
import { Face, FaceStack } from './people/Face'
import { useSecondsTo } from './useSecondsTo'

const NOTICE_ICONS: Record<NoticeKind, { Icon: LucideIcon; color: string }> = {
  done: { Icon: Check, color: 'text-live' },
  failed: { Icon: X, color: 'text-danger' },
  friends: { Icon: Users, color: 'text-accent' },
  tracking: { Icon: Navigation, color: 'text-accent' },
  pin: { Icon: MapPin, color: 'text-accent' },
  bag: { Icon: Backpack, color: 'text-live' },
  death: { Icon: Skull, color: 'text-danger' },
  timer: { Icon: Timer, color: 'text-accent' },
}

/** Whoever asked, as the list of people has them. */
const useAsker = (peerId: string) => usePeople().find((p) => p.peerId === peerId)

/** How far it is to where a request would take the player, as text. */
function useRequestDistance({ peerId, target, toSender }: SyncRequest): string | null {
  const units = useSettings((s) => s.ui.units)
  const asker = useAsker(peerId)
  return useStore((s) => {
    const here = s.snapshot?.local?.position
    const to = (toSender && asker && findMover(s.snapshot, asker.id)?.position) || target.position
    return here ? formatDistance(Math.hypot(to.x - here.x, to.y - here.y, to.z - here.z) / (s.game?.unitsPerMeter ?? 1), units) : null
  })
}

/** Who asks for what, and how far that is. A number counts down while it's about to happen. */
function Asking({ request }: { request: SyncRequest }) {
  const seconds = useSecondsTo(request.goesAt)
  const asker = useAsker(request.peerId)
  const distance = useRequestDistance(request)
  return (
    <>
      <span className="relative shrink-0">
        {asker ? <Face person={asker} size={46} /> : <span className="grid size-[46px] place-items-center rounded-full bg-well"><Users className="size-6" /></span>}
        {request.goesAt !== undefined && <b className="absolute -right-1.5 -bottom-1.5 grid size-6 place-items-center rounded-full bg-accent text-body leading-none font-bold tabular-nums text-accent-ink ring-2 ring-panel">{seconds}</b>}
      </span>
      <p className="min-w-0 flex-1 leading-snug">
        <b className="block text-name font-semibold">{requestText(request)}</b>
        {distance && <span className="text-ink-dim">{t('{{distance}} from here', { distance })}</span>}
      </p>
    </>
  )
}

/** Those whose requests wait behind this one. */
function Waiting({ requests }: { requests: SyncRequest[] }) {
  const people = usePeople()
  const faces = people.filter((p) => requests.some((r) => r.peerId === p.peerId))
  return (
    <span className="flex min-w-0 items-center gap-2 text-ink-dim">
      <FaceStack people={faces} size={24} max={4} />
      {t('{{count}} more waiting', { count: requests.length })}
    </span>
  )
}

/** A request on the map, with its buttons. */
function Request({ request }: { request: SyncRequest }) {
  const playerId = useSyncStore((s) => s.peers[request.peerId]?.playerId)
  const trusted = useSettings((s) => s.ui.trustedPlayers.some((p) => p.id === playerId))
  const teleport = request.kind === 'teleport'
  const counting = request.goesAt !== undefined
  return (
    <div className="glass pointer-events-auto w-[340px] rounded-card p-3 text-body">
      <div className="flex items-center gap-3">
        <Asking request={request} />
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <Button tone="primary" onClick={() => acceptRequest(request.id)}>
          {teleport ? <Zap className="size-4" /> : <Navigation className="size-4" />} {counting ? t('Teleport now') : teleport ? t('Teleport') : t('Track')}
        </Button>
        <Button onClick={() => dismissRequest(request.id)}>{counting ? t('Cancel') : t('Ignore')}</Button>
      </div>
      {playerId && !trusted && (
        <button
          type="button"
          className="mt-2 touch:-mb-2 touch:mt-0.5 touch:py-2 cursor-pointer px-1 text-left text-small text-ink-dim hover:text-ink hover:underline"
          onClick={() => {
            setTrusted({ id: playerId, name: request.from }, true)
            acceptRequest(request.id)
          }}
        >
          {t('Always accept from {{name}}', { name: request.from })}
        </button>
      )}
    </div>
  )
}

/** What other players want this one to do, one at a time: the rest waits behind it. */
export function SyncRequests() {
  const requests = useSyncStore((s) => s.requests)
  const request = keyRequest(requests)
  if (!request) return null
  const others = requests.filter((r) => r !== request)
  return (
    // On a small screen it gives way to the card above: the rest is still there to scroll to.
    <div data-area="requests" className="scroll-thin flex flex-col gap-2 large:pointer-events-auto large:min-h-[104px] large:shrink-[6] large:overflow-y-auto large:rounded-card">
      <Request key={request.id} request={request} />
      {others.length > 0 && (
        <div className="glass pointer-events-auto flex w-[340px] items-center justify-between gap-2 rounded-card py-1.5 pr-1.5 pl-3 text-body">
          <Waiting requests={others} />
          <Button small tone="plain" onClick={dismissAllRequests}>
            {t('No to all {{count}}', { count: requests.length })}
          </Button>
        </div>
      )}
    </div>
  )
}

/** A key over the game and what it does: it can't be clicked there. */
function KeyFor({ hotkey, primary, children }: { hotkey: Hotkey; primary?: boolean; children: ReactNode }) {
  return (
    <span className={`flex items-center gap-2 rounded-control py-1.5 pr-3 pl-1.5 text-name font-semibold whitespace-nowrap ${primary ? 'bg-accent text-accent-ink' : 'bg-well'}`}>
      <Kbd solid={primary}>{hotkeyLabel(hotkey)}</Kbd> {children}
    </span>
  )
}

/** A request over the game: there the keys answer it, one at a time. */
function RequestNotice({ request, others }: { request: SyncRequest; others: SyncRequest[] }) {
  const accept = useSettings((s) => s.app?.action_keys.accept_request ?? null)
  const dismiss = useSettings((s) => s.app?.action_keys.dismiss_request ?? null)
  const counting = request.goesAt !== undefined
  // Without a keyboard nobody has those keys: the map has the same as buttons.
  const touch = useTouch()
  const gameMode = useGameMode()
  return (
    <div className="glass surface-in flex max-w-full flex-col gap-2 rounded-card p-3 pr-4 text-body">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2.5">
        <div className="flex max-w-[380px] min-w-0 items-center gap-3">
          <Asking request={request} />
        </div>
        {!touch && !gameMode && (accept || dismiss) ? (
          <span className="flex shrink-0 items-center gap-2">
            {accept && <KeyFor hotkey={accept} primary>{counting ? t('Now') : t('Accept')}</KeyFor>}
            {dismiss && <KeyFor hotkey={dismiss}>{counting ? t('Cancel') : t('Ignore')}</KeyFor>}
          </span>
        ) : (
          <span className="text-ink-dim">{t('Open the map to answer')}</span>
        )}
      </div>
      {others.length > 0 && (
        <div className="border-t border-line pt-2">
          <Waiting requests={others} />
        </div>
      )}
    </div>
  )
}

/**
 * While playing, drawn over the game (which can't be clicked): requests waiting for an
 * answer, and what friends just did, at the top of the screen.
 */
export function SyncNotices() {
  const requests = useSyncStore((s) => s.requests)
  const notices = useSyncStore((s) => s.notices)
  const scale = useHudScale()
  const request = keyRequest(requests)
  if (!hasSyncNotice({ requests, notices })) return null
  return (
    <div className="pointer-events-none absolute inset-x-0 top-5 flex justify-center">
      <div className="flex max-w-[46%] flex-col items-center gap-2" style={{ zoom: scale }}>
        {request && <RequestNotice key={request.id} request={request} others={requests.filter((r) => r !== request)} />}
        {notices.map((n) => {
          const { Icon, color } = NOTICE_ICONS[n.kind]
          return (
            <div key={n.id} className="glass surface-in flex items-center gap-2.5 rounded-popover px-3.5 py-2 text-body leading-snug font-medium">
              <Icon className={`size-4.5 shrink-0 ${color}`} />
              <p>{n.text}</p>
            </div>
          )
        })}
      </div>
    </div>
  )
}
