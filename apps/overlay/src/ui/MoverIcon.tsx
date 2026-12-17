import { iconStyle } from '../lib/game'
import { selectPortrait, useStore } from '../state/store'
import { CategoryIcon } from './CategoryIcon'

/** A player or companion as the map draws them: their portrait, or a dot. */
export function MoverIcon({ color, character, size }: { color: string; character?: string; size: number }) {
  const gameId = useStore((s) => s.game?.id)
  const portrait = useStore(selectPortrait(character))
  if (gameId && portrait) return <CategoryIcon gameId={gameId} icon={portrait} color={color} shape={iconStyle(portrait) === 'tinted' ? 'waypoint' : undefined} size={size} />
  return (
    <span className="grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <span className="size-[58%] rounded-full ring-2 ring-white/80" style={{ background: color }} />
    </span>
  )
}
