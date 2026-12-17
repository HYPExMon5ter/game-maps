// How a marker over the game looks: a dark, see-through drop with the thing's own picture in
// it and its tip at the place, as games draw their own. Off screen it's turned, and the tip
// points the way. Nothing in here moves: `ScreenMarker` does that.

import { useState } from 'react'
import { iconStyle, iconUrl } from '../lib/game'
import { glyphUrl } from '../lib/glyphs'
import { usePeople } from '../lib/party/people'
import { useStore } from '../state/store'
import { TONES, type Tone } from './markerTones'
import { Face } from './people/Face'

/** The drop, pointing up, around its own middle. Outlined in dark as well, so it shows over anything. */
export function Drop({ tone }: { tone: Tone }) {
  const { path, fill, line } = TONES[tone]
  return (
    <svg viewBox="-36 -36 72 72" className="block size-[72px]" aria-hidden="true">
      <path d={path} fill={fill} stroke="rgb(6 10 8 / 0.6)" strokeWidth="4.5" strokeLinejoin="round" />
      <path d={path} fill="none" stroke={line} strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  )
}

/**
 * What a marker stands for: the game's own picture, or the app's symbol called `glyph` while
 * there's none or it can't be loaded.
 */
export function MarkerPicture({ icon, glyph }: { icon?: string; glyph: string }) {
  const gameId = useStore((s) => s.game?.id)
  const [missing, setMissing] = useState<string | null>(null)
  const own = icon && icon !== missing && gameId ? iconUrl(gameId, icon) : null
  if (!own) return <img src={glyphUrl(glyph) ?? ''} alt="" className="size-[25px]" draggable={false} />
  const style = iconStyle(icon!)
  // A picture fills the drop. What has colours of its own needs the dark behind it, whatever the drop's.
  const look = style === 'picture' ? 'size-[34px] rounded-full object-cover' : style === 'item' || style === 'symbol' ? 'size-[34px] rounded-full bg-[#16202d] object-contain p-[3px]' : 'size-[25px] object-contain'
  return <img src={own} alt="" className={look} draggable={false} onError={() => setMissing(icon!)} />
}

/** A player or companion in a marker. */
export function PersonPicture({ id }: { id: string }) {
  const person = usePeople().find((p) => p.id === id)
  return person ? <Face person={person} size={34} /> : null
}
