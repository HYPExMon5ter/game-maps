import { t } from '../i18n'
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react'
import { checkLines, type LineTone } from '../lib/sync/connectionCheck'
import { runConnectionCheck, useSyncStore } from '../lib/sync/sync'
import { gameSettings } from '../settings/model'
import type { ControlProps } from '../settings/registry'
import { Row } from '../settings/rows'
import { useSettings } from '../settings/store'
import { useStore } from '../state/store'
import { Button } from './controls'

const TONES: Record<LineTone, { Icon: typeof CheckCircle2; className: string }> = {
  ok: { Icon: CheckCircle2, className: 'text-live' },
  warn: { Icon: AlertTriangle, className: 'text-ink' },
  bad: { Icon: XCircle, className: 'text-danger' },
}

/** Tests the way to the player's friends and says what's in it. */
export function ConnectionCheck({ ctx, ...text }: ControlProps) {
  const playTogether = useSettings((s) => gameSettings(s.ui, ctx.game?.id).playTogether)
  const others = useStore((s) => s.snapshot?.others)
  const session = useSyncStore((s) => s.session)
  const peers = useSyncStore((s) => s.peers)
  const failures = useSyncStore((s) => s.failures)
  const report = useSyncStore((s) => s.report)
  const checking = useSyncStore((s) => s.checking)
  const lines = report ? checkLines({ report, playTogether, session, players: others ?? [], peers: Object.values(peers), failures }) : []
  return (
    <div className="pb-1.5">
      <Row {...text}>
        <Button disabled={checking} onClick={() => void runConnectionCheck()}>
          <RefreshCw className={`size-4 ${checking ? 'animate-spin' : ''}`} /> {checking ? t('Checking…') : report ? t('Check again') : t('Check connection')}
        </Button>
      </Row>
      {lines.length > 0 && (
        <ul className="flex flex-col gap-2 rounded-control bg-well p-3">
          {lines.map(({ tone, title, detail }, i) => {
            const { Icon, className } = TONES[tone]
            return (
              <li key={i} className="flex gap-2 text-body leading-snug">
                <Icon className={`mt-px size-4 shrink-0 ${className}`} />
                <span>
                  {t(title)}
                  {detail && <span className="block text-small text-ink-dim">{t(detail)}</span>}
                </span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
