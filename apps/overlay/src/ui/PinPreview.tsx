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

/** Width over height of the last photo shown. A game's photos all have one shape, so the next
 * one's box has it from the start, and what's below doesn't move when the photo is in. */
let lastShape = 8 / 5

function Picture({ url, photo, name }: { url: string; photo: boolean; name: string }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [failed, setFailed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [shape, setShape] = useState(lastShape)
  if (failed) return null

  // A photo's box takes the photo's own shape, so it fills the pane edge to edge. On a short
  // screen the box gets lower to keep the action buttons close at hand: the entire image
  // stays visible, and a blur of itself fills the sides.
  const label = t('Enlarge {{name}}', { name })
  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={!loaded}
        onClick={() => dialog.current?.showModal()}
        style={photo ? { aspectRatio: shape } : undefined}
        className={`group relative mt-3 grid w-full cursor-zoom-in place-items-center overflow-hidden rounded-xl border border-line bg-radial from-white/10 to-black/30 focus-visible:outline-accent ${photo ? 'max-h-[clamp(92px,calc(100vh-525px),310px)]' : 'h-[clamp(74px,15vh,130px)] py-2'}`}
      >
        {photo && loaded && <img src={url} alt="" draggable={false} className="absolute size-full scale-125 object-cover opacity-50 blur-lg" />}
        <img
          src={url}
          alt={name}
          decoding="async"
          draggable={false}
          onLoad={(e) => {
            if (photo) {
              lastShape = e.currentTarget.naturalWidth / e.currentTarget.naturalHeight
              setShape(lastShape)
            }
            setLoaded(true)
          }}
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
