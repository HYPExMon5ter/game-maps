// Where an add-on's data is when it isn't here yet: its size and a button to get it, the
// download's progress, or that there's none for this map yet.

import { Download } from 'lucide-react'
import { t } from '../i18n'
import { formatSize } from '../launcher/view'
import { ProgressBar } from '../launcher/Notices'
import type { PartState } from '../state/backendState'
import { Button } from '../ui/controls'
import { fetchPart } from './state'

export function PartDownload({ gameId, part, state, compact }: { gameId: string; part: string; state: PartState; compact?: boolean }) {
  if (state.state === 'installed') return null
  if (state.state === 'none') return <p className="text-small text-ink-dim">{t("This map's guide data isn't published yet. It downloads by itself once it is.")}</p>
  if (state.state === 'downloading') {
    return (
      <div className="grid gap-1.5" role="status">
        <ProgressBar value={state.progress} />
        <p className="text-small tabular-nums text-ink-dim">{t('Downloading the guide data: {{percent}}% of {{size}}', { percent: Math.round(state.progress * 100), size: formatSize(state.total) })}</p>
      </div>
    )
  }
  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? '' : 'justify-center'}`}>
      {state.error && <p className="w-full text-small text-danger">{t(state.error)}</p>}
      <Button tone={compact ? 'default' : 'primary'} onClick={() => fetchPart(gameId, part, state)}>
        <Download className="size-4" aria-hidden="true" /> {state.error ? t('Try again') : t('Download the guide data')} {formatSize(state.size)}
      </Button>
    </div>
  )
}
