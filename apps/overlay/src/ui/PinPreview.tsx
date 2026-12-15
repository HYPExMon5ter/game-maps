import { Expand } from 'lucide-react'
import { useRef, useState } from 'react'
import { t } from '../i18n'
import { pinName } from '../i18n/pins'
import { pinPreview, type Pin } from '../lib/game'
import { useSettings } from '../settings/store'
import { CloseButton } from './controls'

/** Only a selected pin asks for a picture. Never load these into the map's sprite atlas. */
export function PinPreview({ gameId, pin }: { gameId: string; pin: Pin }) {
  const enabled = useSettings((s) => s.ui.pinPreviews)
  const preview = enabled && pinPreview(gameId, pin)
  if (!preview) return null
  return <Picture key={preview.url} {...preview} name={pinName(pin)} />
}

function Picture({ url, photo, name }: { url: string; photo: boolean; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  if (failed) return null

  // The entire image stays visible even on a short screen. Keep the action
  // buttons close at hand, then offer the original frame on demand.
  const label = t('Enlarge {{name}}', { name })
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={!loaded}
        onClick={() => dialog.current?.showModal()}
        className={`group relative mt-3 grid w-full cursor-zoom-in place-items-center overflow-hidden rounded-xl border border-line bg-radial from-white/10 to-black/30 focus-visible:outline-accent ${photo ? 'h-[clamp(92px,calc(100vh-525px),266px)]' : 'h-[clamp(74px,15vh,130px)] py-2'}`}
      >
        <img
          src={url}
          alt={name}
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`absolute size-full object-contain ${photo ? '' : 'p-2.5 drop-shadow-lg'} ${loaded ? '' : 'invisible'}`}
        />
        <span className="absolute right-2 bottom-2 rounded-md bg-black/55 p-1.5 text-white/80 group-hover:text-white">
          <Expand className="size-3.5" />
        </span>
      </button>
      <dialog
        ref={dialog}
        aria-label={name}
        onClick={(e) => {
          if (e.target === e.currentTarget) dialog.current?.close()
        }}
        onKeyDown={(e) => e.stopPropagation()}
        className="glass pointer-events-auto m-auto max-h-[90vh] max-w-[90vw] rounded-2xl text-ink backdrop:bg-black/65"
      >
        <div className="flex items-center justify-between gap-4 px-4 py-2">
          <h3 className="min-w-0 truncate font-display font-semibold">{name}</h3>
          <CloseButton onClick={() => dialog.current?.close()} />
        </div>
        <img
          src={url}
          alt={name}
          draggable={false}
          className={`mx-auto max-h-[calc(90vh-60px)] max-w-full object-contain ${photo ? 'w-auto' : 'w-[280px] p-6'}`}
        />
      </dialog>
    </>
  )
}
