// The settings panel over the full map (see `settings/SettingsView`).

import { t } from '../i18n'
import { lazy, Suspense, useCallback } from 'react'
import { useStore } from '../state/store'

const SettingsView = lazy(() => import('../settings/SettingsView').then((m) => ({ default: m.SettingsView })))

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const gameId = useStore((s) => s.game?.id ?? null)
  const notify = useStore((s) => s.notify)
  const onError = useCallback((message: string) => notify(message, 'error'), [notify])
  return (
    <div data-area="card" className="glass surface-in pointer-events-auto h-[min(600px,100%)] w-[620px] max-w-full overflow-hidden rounded-2xl">
      <Suspense fallback={<div className="grid h-full place-items-center text-[13px] text-ink-faint">{t('Loading settings…')}</div>}>
        <SettingsView window="map" initialGameId={gameId} onClose={onClose} onError={onError} />
      </Suspense>
    </div>
  )
}
