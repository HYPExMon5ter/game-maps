// A pin as the map draws it, for lists and cards: the same badge, from the same cache.

import { useEffect, useRef } from 'react'
import type { BadgeShape, Category } from '../lib/game'
import { badgeKey, BADGE_PIXELS, getBadgeImage } from '../map/badges'

export function CategoryIcon({ gameId, category, icon, color, shape, size = 22 }: { gameId: string; category?: Category; icon?: string; color?: string; shape?: BadgeShape; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const art = icon ?? category?.icon ?? 'builtin:pin'
  const tint = color ?? category?.color ?? '#ffffff'
  const outline = shape ?? category?.shape
  useEffect(() => {
    let current = true
    void getBadgeImage(gameId, badgeKey(tint, art, outline), tint, art, outline).then((badge) => {
      if (current) canvas.current?.getContext('2d')?.putImageData(badge, 0, 0)
    })
    return () => {
      current = false
    }
  }, [gameId, art, tint, outline])
  return <canvas ref={canvas} width={BADGE_PIXELS} height={BADGE_PIXELS} className="shrink-0" style={{ width: size, height: size }} aria-hidden="true" />
}
