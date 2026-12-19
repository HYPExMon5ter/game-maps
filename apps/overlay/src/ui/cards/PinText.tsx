// A pin's description: its lines of text, and each line that lists items (what a chest holds,
// what a node drops) as a row of the items' inventory pictures with how many, where the map
// pack has the pictures. The names show on hover.

import { t } from '../../i18n'
import { itemText, pinLines, type ItemLine, type ListedItem } from '../../i18n/pins'
import { iconUrl, type Pin } from '../../lib/game'
import { useStore } from '../../state/store'

export function PinText({ pin, gameId }: { pin: Pin; gameId: string }) {
  const icons = useStore((s) => s.itemIcons)
  return (
    <div className="grid gap-2 leading-relaxed text-ink-dim">
      {pinLines(pin).map((line, i) =>
        typeof line === 'string' ? (
          <p key={i} className="whitespace-pre-wrap">
            {line}
          </p>
        ) : (
          <Items key={i} line={line} gameId={gameId} icons={icons} />
        ),
      )}
    </div>
  )
}

function Items({ line, gameId, icons }: { line: ItemLine; gameId: string; icons: Record<string, string> | undefined }) {
  if (!line.items.some((item) => icons?.[item.name])) return <p>{line.text}</p>
  return (
    <div className="grid gap-1">
      <span className="text-small font-semibold">{line.label}</span>
      <ul className="flex flex-wrap gap-1.5" aria-label={line.label}>
        {line.items.map((item) => {
          const icon = icons?.[item.name]
          return <Item key={item.name} item={item} src={icon ? iconUrl(gameId, icon) : null} upTo={line.upTo} />
        })}
      </ul>
    </div>
  )
}

function Item({ item, src, upTo }: { item: ListedItem; src: string | null; upTo: boolean }) {
  const text = upTo && item.count > 1 ? t('{{item}}, up to {{count}}', { item: t(item.name), count: item.count }) : itemText(item)
  return (
    <li title={text} className="relative grid size-11 place-items-center rounded-control bg-well touch:size-13">
      {src ? (
        <img src={src} alt={text} className="size-9 object-contain touch:size-11" draggable={false} />
      ) : (
        <span className="line-clamp-3 px-0.5 text-center text-[10px] leading-tight text-ink">{t(item.name)}</span>
      )}
      {item.count > 1 && (
        <span aria-hidden="true" className="absolute -right-1 -bottom-1 min-w-4.5 rounded-full bg-panel px-1 text-center text-[11px] leading-4.5 font-semibold text-ink tabular-nums ring-1 ring-line">
          {item.count}
        </span>
      )}
    </li>
  )
}
