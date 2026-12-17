// The settings beside the full map, so what they change shows while they change it (see
// `settings/SettingsView`). As high as there's room for.

import { t } from '../i18n'
import { lazy, Suspense, useCallback } from 'react'
import { useStore } from '../state/store'

const SettingsView = lazy(() => import('../settings/SettingsView').then((m) => ({ default: m.SettingsView })))

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const gameId = useStore((s) => s.game?.id ?? null)
  const notify = useStore((s) => s.notify)
  const onError = useCallback((message: string) => notify(message, 'error'), [notify])
  return (
    <aside data-area="card" aria-label={t('Settings')} className="glass surface-in pointer-events-auto h-full w-[400px] max-w-full overflow-hidden rounded-card">
      <Suspense fallback={<div className="grid h-full place-items-center text-body text-ink-dim">{t('Loading settings…')}</div>}>
        <SettingsView window="map" initialGameId={gameId} onClose={onClose} onError={onError} />
      </Suspense>
    </aside>
  )
}
