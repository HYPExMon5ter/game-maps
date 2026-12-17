import { t } from '../i18n'
import { Download, Loader2 } from 'lucide-react'
import { backend } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { packView } from '../launcher/view'
import { useMapPacks } from '../state/backendState'
import { useStore } from '../state/store'
import { Button } from './controls'

/** Over a generated world with no map yet: it's made from the game the first time. */
function MissingWorldMap() {
  const ready = useStore((s) => s.worldMapReady)
  const name = useStore((s) => s.game?.name)
  const loaded = useStore((s) => !!s.snapshot?.world && s.snapshot.world.id === s.world.id)
  if (ready) return null
  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
      <div className="glass pointer-events-auto w-[320px] rounded-2xl p-4 text-center">
        {loaded ? (
          <>
            <p className="font-display text-[15px] font-semibold">{t('Drawing this world\'s map')}</p>
            <Loader2 className="mx-auto mt-2 size-4 animate-spin text-ink-faint" />
          </>
        ) : (
          <>
            <p className="font-display text-[15px] font-semibold">{t('No map of this world yet')}</p>
            <p className="mt-1 text-[12.5px] text-ink-dim">{t('Every {{game}} world is different. Load this one with Game Maps connected, and its map is drawn from the game.', { game: name ?? t('Unknown') })}</p>
          </>
        )}
      </div>
    </div>
  )
}

/** Over a map that isn't there yet, which would otherwise just be empty. */
export function MissingMap() {
  const worldMaps = useStore((s) => !!s.game?.worldMaps)
  return worldMaps ? <MissingWorldMap /> : <MissingPack />
}

function MissingPack() {
  const game = useStore((s) => s.game)
  const pack = useMapPacks().find((p) => p.game_id === game?.id)
  if (!game || !pack || pack.installed) return null
  const view = packView(pack)
  const download = () => void backend.installMapPack(game.id).catch((e: unknown) => logUiError(`could not download the map: ${String(e)}`))
  return (
    <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
      <div data-area="notice" className="glass pointer-events-auto w-[320px] rounded-2xl p-4 text-center">
        <p className="font-display text-[15px] font-semibold">{t("The {{game}} map isn't downloaded yet", { game: game.name })}</p>
        <p className={`mt-1 text-[12.5px] ${view.tone === 'error' ? 'text-danger' : 'text-ink-dim'}`}>{view.text}</p>
        {view.progress !== null && (
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-black/40">
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${view.progress * 100}%` }} />
          </div>
        )}
        {view.progress !== null && <Loader2 className="mx-auto mt-2 size-4 animate-spin text-ink-faint" />}
        {view.action && (
          <Button tone="primary" className="mt-2.5" onClick={download}>
            <Download className="size-4" /> {view.action}
          </Button>
        )}
      </div>
    </div>
  )
}
