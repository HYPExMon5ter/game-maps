// How a marker over the game looks: a dark, see-through drop with the thing's own picture in
// it and its tip at the place, as games draw their own. Off screen it's turned, and the tip
// points the way. Nothing in here moves: `ScreenMarker` does that.

import { useEffect, useState } from 'react'
import { iconStyle, iconUrl } from '../lib/game'
import { glyphUrl } from '../lib/glyphs'
import { knownFrame, loadFrame, type FrameShape } from '../lib/markerFrame'
import { usePeople } from '../lib/party/people'
import { useStore } from '../state/store'
import { TONES, type Tone } from './markerTones'
import { Face } from './people/Face'

/**
 * The drop, pointing up, around its own middle: the game's own frame where the pack has one,
 * else drawn. An enemy keeps the drawn one, to stand out by its outline too.
 */
export function Drop({ tone }: { tone: Tone }) {
  const { path, fill, line, tint } = TONES[tone]
  const frame = useFrame()
  if (frame && tint) return <GameFrame frame={frame} tint={tint} />
  return (
    <svg viewBox="-36 -36 72 72" className="block size-[72px]" aria-hidden="true">
      <path d={path} fill={fill} stroke="rgb(6 10 8 / 0.6)" strokeWidth="4.5" strokeLinejoin="round" />
      <path d={path} fill="none" stroke={line} strokeWidth="1.8" strokeLinejoin="round" />
    </svg>
  )
}

/** The game's marker frame once it's measured; null while there's none or it can't be used. */
function useFrame(): FrameShape | null {
  // Selectors run with every snapshot for every marker: they only read, the address is made in render.
  const gameId = useStore((s) => s.game?.id)
  const name = useStore((s) => s.game?.markerArt?.frame)
  const url = gameId && name && /^[A-Za-z0-9_-]+$/.test(name) ? iconUrl(gameId, `game:${name}`) : null
  const [, measured] = useState(0)
  useEffect(() => {
    if (!url || knownFrame(url) !== undefined) return
    let live = true
    void loadFrame(url).then(() => live && measured((n) => n + 1))
    return () => void (live = false)
  }, [url])
  return (url && knownFrame(url)) || null
}

/**
 * The frame, as wide as the drawn drop with its round end where the drawn one's is, so the picture
 * sits in it, and tinted as the game does: its gray times the colour.
 */
function GameFrame({ frame, tint }: { frame: FrameShape; tint: string }) {
  const { url, width, height, box, turn } = frame
  const sideways = turn === 90 || turn === 270
  const scale = 40 / (sideways ? box.h : box.w)
  const tall = (sideways ? box.w : box.h) * scale
  const picture = `url("${url}")`
  const place = { size: `${width * scale}px ${height * scale}px`, position: `${-box.x * scale}px ${-box.y * scale}px` }
  return (
    <div className="relative size-[72px]" aria-hidden="true">
      <div className="absolute left-4 grid place-items-center drop-shadow-[0_0_1.5px_rgb(6_10_8/0.8)]" style={{ top: 56 - tall, width: 40, height: tall }}>
        <div
          style={{
            width: box.w * scale,
            height: box.h * scale,
            flex: 'none',
            transform: turn ? `rotate(${turn}deg)` : undefined,
            backgroundImage: picture,
            backgroundColor: tint,
            backgroundBlendMode: 'multiply',
            backgroundSize: place.size,
            backgroundPosition: place.position,
            maskImage: picture,
            maskSize: place.size,
            maskPosition: place.position,
            maskRepeat: 'no-repeat',
          }}
        />
      </div>
    </div>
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
