import { t } from '../i18n'
import { Backpack, Check, MapPin, Navigation, Skull, Timer, Users, X, Zap, type LucideIcon } from 'lucide-react'
import { hotkeyLabel } from '../lib/keys'
import { useGameMode } from '../lib/screen'
import { acceptRequest, dismissAllRequests, dismissRequest, hasSyncNotice, keyRequest, requestText, useSyncStore, type NoticeKind, type SyncRequest } from '../lib/sync/sync'
import { setTrusted } from '../lib/sync/trust'
import { useTouch } from '../lib/touch'
import { useSettings } from '../settings/store'
import { Button, Kbd } from './controls'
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

/** A request on the map, with its buttons. */
function Request({ request }: { request: SyncRequest }) {
  const seconds = useSecondsTo(request.goesAt)
  const playerId = useSyncStore((s) => s.peers[request.peerId]?.playerId)
  const trusted = useSettings((s) => s.ui.trustedPlayers.some((p) => p.id === playerId))
  const teleport = request.kind === 'teleport'
  const counting = request.goesAt !== undefined
  const no = counting ? t('Cancel') : t('Ignore')
  return (
    <div className="glass pointer-events-auto w-[340px] rounded-2xl p-3">
      <div className="flex items-start gap-2.5">
        <Users className="mt-0.5 size-4 shrink-0 text-accent" />
        <p className="min-w-0 flex-1 text-[13px] leading-snug">{requestText(request)}</p>
        {counting && <span className="font-display text-[17px] font-semibold leading-none tabular-nums text-accent">{seconds}</span>}
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2">
        <Button tone="primary" onClick={() => acceptRequest(request.id)}>
          {teleport ? <Zap className="size-4" /> : <Navigation className="size-4" />} {counting ? t('Teleport now') : teleport ? t('Teleport') : t('Track')}
        </Button>
        <Button onClick={() => dismissRequest(request.id)}>{no}</Button>
      </div>
      {playerId && !trusted && (
        <button
          type="button"
          className="mt-2 touch:-mb-2 touch:mt-0.5 touch:py-2 cursor-pointer px-1 text-left text-[11.5px] text-ink-dim hover:text-ink hover:underline"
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
  const others = requests.length - 1
  return (
    // On a small screen it gives way to the card above: the rest is still there to scroll to.
    <div data-area="requests" className="scroll-thin flex flex-col gap-2 large:pointer-events-auto large:min-h-[104px] large:shrink-[6] large:overflow-y-auto large:rounded-2xl">
      <Request key={request.id} request={request} />
      {others > 0 && (
        <div className="glass pointer-events-auto flex w-[340px] items-center justify-between gap-2 rounded-2xl py-1.5 pr-1.5 pl-3 text-ink-dim">
          {t('{{count}} more waiting', { count: others })}
          <Button small tone="plain" onClick={dismissAllRequests}>
            {t('No to all {{count}}', { count: requests.length })}
          </Button>
        </div>
      )}
    </div>
  )
}

const NOTICE = 'glass flex items-center gap-2.5 rounded-xl px-3.5 py-2 text-[13px] touch:text-[16px] tv:text-[16px] leading-snug'

/** A request over the game: there the keys answer it, one at a time. */
function RequestNotice({ request, others }: { request: SyncRequest; others: number }) {
  const seconds = useSecondsTo(request.goesAt)
  const accept = useSettings((s) => s.app?.action_keys.accept_request ?? null)
  const dismiss = useSettings((s) => s.app?.action_keys.dismiss_request ?? null)
  const counting = request.goesAt !== undefined
  // Without a keyboard nobody has those keys: the map has the same as buttons.
  const touch = useTouch()
  const gameMode = useGameMode()
  const Icon = request.kind === 'teleport' ? Zap : Navigation
  return (
    <div className={NOTICE}>
      <Icon className="size-4 shrink-0 text-accent" />
      <p>{requestText(request)}</p>
      {counting && <span className="font-display text-[17px] font-semibold leading-none tabular-nums text-accent">{seconds}</span>}
      {!touch && !gameMode && (accept || dismiss) ? (
        <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-ink-dim">
          {accept && <><Kbd>{hotkeyLabel(accept)}</Kbd> {counting ? t('Now') : t('Accept')}</>}
          {dismiss && <><Kbd>{hotkeyLabel(dismiss)}</Kbd> {counting ? t('Cancel') : t('Ignore')}</>}
        </span>
      ) : (
        <span className="text-ink-faint">{t('· open the map to accept')}</span>
      )}
      {others > 0 && <span className="text-ink-dim">{t('{{count}} more waiting', { count: others })}</span>}
    </div>
  )
}

/**
 * While playing, drawn over the game (which can't be clicked): requests waiting for an
 * answer, and what friends just did. Sits below the danger count at the top of the screen.
 */
export function SyncNotices() {
  const requests = useSyncStore((s) => s.requests)
  const notices = useSyncStore((s) => s.notices)
  const request = keyRequest(requests)
  if (!hasSyncNotice({ requests, notices })) return null
  return (
    <div className="pointer-events-none absolute left-1/2 top-12 flex max-w-[90%] large:w-max large:max-w-[45%] -translate-x-1/2 flex-col items-center gap-2">
      {request && <RequestNotice key={request.id} request={request} others={requests.length - 1} />}
      {notices.map((n) => {
        const { Icon, color } = NOTICE_ICONS[n.kind]
        return (
          <div key={n.id} className={NOTICE}>
            <Icon className={`size-4 shrink-0 ${color}`} />
            <p>{n.text}</p>
          </div>
        )
      })}
    </div>
  )
}
