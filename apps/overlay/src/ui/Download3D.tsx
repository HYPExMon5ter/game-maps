// Over the map once the player picks 3D without having the 3D data yet: what it is and
// how big, then the download's progress. The 3D view turns on by itself when it's done.

import { useEffect, useRef } from 'react'
import { t } from '../i18n'
import { Box, Download } from 'lucide-react'
import { backend } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { useControllerFocus } from '../lib/focusNav'
import { formatSize } from '../launcher/view'
import { useSettings } from '../settings/store'
import { useStore } from '../state/store'
import { EXTRA_3D, use3DDownload, useView3D } from '../state/view3d'
import { Button } from './controls'

export function Download3D() {
  const gameId = useStore((s) => s.game?.id)
  const offer = useView3D((s) => s.offer)
  const setOffer = useView3D((s) => s.setOffer)
  const withCaves = useStore((s) => !!s.map?.layerTiles?.caves)
  const setUi = useSettings((s) => s.setUi)
  const download = use3DDownload()
  useEffect(() => {
    if (offer && (offer !== gameId || download.state === 'installed')) setOffer(null)
  }, [offer, gameId, download.state, setOffer])
  const card = useRef<HTMLDivElement>(null)
  useControllerFocus(card, offer)
  if (!gameId || offer !== gameId || (download.state !== 'available' && download.state !== 'downloading')) return null

  const start = () => {
    setUi({ map3d: true })
    void backend.installMapExtra(gameId, EXTRA_3D).catch((e: unknown) => logUiError(`could not download the 3D map: ${String(e)}`))
  }
  const use2d = () => {
    setUi({ map3d: false })
    setOffer(null)
  }

  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
      <div ref={card} data-area="card" className="glass pointer-events-auto w-[340px] rounded-2xl p-4 text-center" role="dialog" aria-label={t('Download the 3D map')}>
        <Box className="mx-auto size-5 text-accent" />
        {download.state === 'downloading' ? (
          <>
            <p className="mt-1.5 font-display text-[15px] font-semibold">{t('Downloading the 3D map')}</p>
            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/40">
              <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${download.progress * 100}%` }} />
            </div>
            <p className="mt-1.5 text-[12.5px] tabular-nums text-ink-dim">
              {t("{{percent}}% of {{size}}. It opens as soon as it's here.", { percent: Math.round(download.progress * 100), size: formatSize(download.total) })}
            </p>
            <Button className="mt-3" onClick={use2d}>
              {t('Use 2D for now')}
            </Button>
          </>
        ) : download.error ? (
          <>
            <p className="mt-1.5 font-display text-[15px] font-semibold">{t('The 3D map didn\'t download')}</p>
            <p className="mt-1 text-[12.5px] text-danger">{t(download.error)}</p>
            <div className="mt-3 flex justify-center gap-2">
              <Button onClick={use2d}>{t('Use 2D')}</Button>
              <Button tone="primary" onClick={start}>
                <Download className="size-4" /> {t('Try again')}
              </Button>
            </div>
          </>
        ) : (
          <>
            <p className="mt-1.5 font-display text-[15px] font-semibold">{t('Download the 3D map?')}</p>
            <p className="mt-1 text-[12.5px] text-ink-dim">
              {withCaves
                ? t('Tilt the island to see its hills and rotate 3D models of caves and bunkers. This optional download is {{size}}.', { size: formatSize(download.size) })
                : t('Tilt and rotate the terrain. This optional download is {{size}}.', { size: formatSize(download.size) })}
            </p>
            <div className="mt-3 flex justify-center gap-2">
              <Button onClick={() => setOffer(null)}>{t('Not now')}</Button>
              <Button tone="primary" onClick={start}>
                <Download className="size-4" /> {t('Download')} {formatSize(download.size)}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
