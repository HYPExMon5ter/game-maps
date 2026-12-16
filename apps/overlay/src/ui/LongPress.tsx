import { useEffect, useState } from 'react'
import { watchLongPress, type PressTip } from '../lib/longPress'
import { useUiScale } from '../lib/uiScale'

/** How long a name stays up. */
const TIP_MS = 2000
/** Clear of the finger that asked for it. */
const FINGER = 28

/** Long presses for the whole window (see `lib/longPress`), and the names they bring up. */
export function LongPress() {
  const uiScale = useUiScale()
  const [tip, setTip] = useState<PressTip | null>(null)
  useEffect(() => watchLongPress(window, setTip), [])
  useEffect(() => {
    if (!tip) return
    const hide = () => setTip(null)
    const id = setTimeout(hide, TIP_MS)
    window.addEventListener('pointerdown', hide)
    return () => {
      clearTimeout(id)
      window.removeEventListener('pointerdown', hide)
    }
  }, [tip])
  if (!tip) return null
  const { innerWidth: width, innerHeight: height } = window
  // Grows away from the nearest edges, so all of it is on the screen.
  return (
    <div
      role="status"
      className="glass pointer-events-none fixed z-60 max-w-[280px] rounded-lg px-2.5 py-1.5 text-[13px] leading-snug"
      style={{
        zoom: uiScale,
        background: 'var(--color-panel-solid)',
        ...(tip.x < width / 2 ? { left: Math.max(8, tip.x - FINGER) / uiScale } : { right: Math.max(8, width - tip.x - FINGER) / uiScale }),
        ...(tip.y > height / 4 ? { bottom: (height - tip.y + FINGER) / uiScale } : { top: (tip.y + FINGER) / uiScale }),
      }}
    >
      {tip.text}
    </div>
  )
}
