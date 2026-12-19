// The Long Dark's field guide: every item, as a catalog in an open journal. The left page is the
// index or a category's items, the right the item open: its picture, what it is, its numbers,
// its variants, where it's found (and its pins on the map), what it's made from and used in.
// Loot pins show their item's entry on their card.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { ArrowLeft, BookOpen, Crosshair, FileText, HeartPulse, Layers, MapPin, Package, Shirt, Utensils, Wrench, type LucideIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { t } from '../../i18n'
import { useGameSetting } from '../../settings/store'
import { useStore } from '../../state/store'
import type { AddonModule, GuidePageProps, PinSectionProps } from '../types'
import { describe, entry, parseEntry, pinOfItem, recipeName, itemOfPin, searchGuide } from './entries'
import { categoryName, categoryTree, itemsIn, pageItem, type Guide, type GuideItem } from './guide'
import { Book, Empty, EntryId, EntryLink, Heading, OnePageBack, Page, roman, StarButton, Thumb, twoDigits, guideData } from './Journal'
import { About } from './About'
import { starredPage } from './Starred'

/** A picture for a category, by what its id says it holds. */
function categoryIcon(id: string): LucideIcon {
  const icons: [RegExp, LucideIcon][] = [
    [/tool|gear|equip/i, Wrench],
    [/cloth|wear|feet|hand|head|torso|leg/i, Shirt],
    [/food|provision|meat|drink|cook/i, Utensils],
    [/aid|medic|treat|heal/i, HeartPulse],
    [/material|resource|component|fuel|hide/i, Layers],
    [/arsenal|weapon|ammo|rifle|bow|gun/i, Crosshair],
    [/finding|document|note|book|key|memento/i, FileText],
  ]
  return icons.find(([re]) => re.test(id))?.[1] ?? Package
}

function Catalog({ game, data: guide, entry: open, on, nav }: GuidePageProps<Guide>) {
  const opened = parseEntry(open)
  const shown = opened?.kind === 'item' ? guide.items.get(opened.id) : undefined
  const item = shown && pageItem(guide, shown.id)
  // The category picked from the index, for the entry open then; another entry brings its own.
  const [picked, setPicked] = useState<{ category: string | null; for: string | null } | null>(null)
  const category = picked && picked.for === open ? picked.category : (item?.category ?? null)
  const pick = (id: string | null) => setPicked({ category: id, for: open })
  return (
    <Book
      show={shown ? 'right' : 'left'}
      left={category ? <CategoryPage guide={guide} category={category} open={item?.id ?? null} onIndex={() => pick(null)} nav={nav} /> : <IndexPage guide={guide} onPick={pick} />}
      right={shown && item ? <ItemPage key={item.id} gameId={game.id} guide={guide} item={item} shown={shown} on={on} nav={nav} /> : <RecentPage gameId={game.id} guide={guide} nav={nav} hint={category ? t('Pick an item to read about it.') : t('Pick a part of the catalog.')} />}
    />
  )
}

function IndexPage({ guide, onPick }: { guide: Guide; onPick: (id: string) => void }) {
  const tree = useMemo(() => categoryTree(guide), [guide])
  return (
    <Page title={t('Catalog')}>
      {tree.length === 0 && <Empty>{t('The guide has no items yet.')}</Empty>}
      {tree.map(({ category, children }, i) => {
        const Icon = categoryIcon(category.id)
        return (
          <button key={category.id} type="button" className="tld-row py-4!" onClick={() => onPick(category.id)}>
            <span className="tld-numeral">{roman(i + 1)}</span>
            <Icon className="size-6 shrink-0" aria-hidden="true" />
            <span className="min-w-0">
              <span className="tld-heading block text-[26px] leading-tight text-[var(--j-ink)]!">{categoryName(guide, category.id)}</span>
              {children.length > 0 && <span className="block text-[15px] text-[var(--j-ink-dim)]">{children.map((c) => categoryName(guide, c.id)).join(' · ')}</span>}
            </span>
          </button>
        )
      })}
    </Page>
  )
}

function CategoryPage({ guide, category, open, onIndex, nav }: { guide: Guide; category: string; open: string | null; onIndex: () => void; nav: GuidePageProps<Guide>['nav'] }) {
  const items = useMemo(() => itemsIn(guide, category), [guide, category])
  // Under the headings of the categories inside this one, those first that come first in the file.
  const groups = useMemo(() => {
    const order = guide.categories.map((c) => c.id)
    const by = new Map<string, GuideItem[]>()
    for (const item of items) {
      const key = item.category === category ? (item.subcategory ?? '') : category
      by.set(key, [...(by.get(key) ?? []), item])
    }
    return [...by.entries()].sort(([a], [b]) => (a === '' ? -1 : b === '' ? 1 : order.indexOf(a) - order.indexOf(b)))
  }, [guide, items, category])
  let n = 0
  return (
    <Page
      title={categoryName(guide, category)}
      foot={
        <button type="button" className="tld-button" onClick={onIndex}>
          <ArrowLeft className="size-4" aria-hidden="true" /> {t('Catalog')}
        </button>
      }
    >
      {groups.map(([sub, list]) => (
        <div key={sub}>
          {sub && groups.length > 1 && <Heading>{categoryName(guide, sub)}</Heading>}
          {list.map((item) => (
            <button key={item.id} type="button" className="tld-row" aria-current={item.id === open} onClick={() => nav.open(entry('item', item.id))}>
              <span className="tld-numeral">{twoDigits(++n)}</span>
              <Thumb src={guide.image(item.image)} />
              <span className="min-w-0 text-[17px] font-semibold">{guide.text(item.name)}</span>
            </button>
          ))}
        </div>
      ))}
    </Page>
  )
}

/** When nothing is open: what was opened last, to go back to. */
function RecentPage({ gameId, guide, nav, hint }: { gameId: string; guide: Guide; nav: GuidePageProps<Guide>['nav']; hint: string }) {
  const recent = useGameSetting(gameId, 'guideRecent')
  const items = recent.filter((e) => parseEntry(e)?.kind === 'item').slice(0, 8)
  return (
    <Page title={t('Contents')}>
      <p className="mt-2 text-[17px] text-[var(--j-ink-dim)]">{hint}</p>
      {items.length > 0 && (
        <>
          <Heading>{t('Opened lately')}</Heading>
          {items.map((key) => {
            const d = describe(guide, key)
            return d ? (
              <button key={key} type="button" className="tld-row" onClick={() => nav.open(key)}>
                <Thumb src={d.image} size={40} />
                <span className="min-w-0 flex-1 font-semibold">{d.title}</span>
                <span className="text-[14px] text-[var(--j-ink-dim)]">{d.kind}</span>
              </button>
            ) : null
          })}
        </>
      )}
    </Page>
  )
}

function ItemPage({ gameId, guide, item, shown, on, nav }: { gameId: string; guide: Guide; item: GuideItem; shown: GuideItem; on: ReadonlySet<string>; nav: GuidePageProps<Guide>['nav'] }) {
  const { text } = guide
  const variants = [item.id, ...(item.variants ?? []).filter((v) => guide.items.has(v))]
  const gamePins = useStore((s) => s.gamePins)
  const pinCount = useMemo(() => gamePins.filter(pinOfItem(item)).length, [gamePins, item])
  const made = on.has('tld-crafting') ? (guide.recipesFor.get(shown.id) ?? []) : []
  const usedIn = on.has('tld-crafting') ? (guide.recipesUsing.get(shown.id) ?? []) : []
  const note = on.has('tld-notes') ? guide.notesIn.get(shown.id) : undefined
  const stats = [
    ...(shown.weightKg !== undefined ? [{ label: t('Weight'), value: `${shown.weightKg.toLocaleString()} ${t('kg')}` }] : []),
    ...(shown.stats ?? []).map((s) => ({ label: text(s.label), value: `${typeof s.value === 'number' ? s.value.toLocaleString() : text(s.value)}${s.unit ? (s.unit === '%' ? ' %' : ` ${s.unit}`) : ''}` })),
  ]
  const found = (shown.foundIn ?? item.foundIn ?? []).filter((f): f is string => typeof f === 'string')
  return (
    <Page
      title={text(shown.name)}
      foot={
        <>
          <OnePageBack onBack={() => nav.back() || nav.page('catalog')} />
          <EntryId id={shown.id} />
          <StarButton gameId={gameId} entry={entry('item', item.id)} />
        </>
      }
    >
      <div className="tld-box mt-1 grid grid-cols-[minmax(120px,38%)_1fr] items-center gap-4 p-4">
        <Thumb src={guide.image(shown.image ?? item.image)} size={150} alt={text(shown.name)} />
        <div className="min-w-0 border-l-[1.5px] border-[var(--j-rule)] pl-4">
          <Heading>{t('Description')}</Heading>
          <p className="text-[16px] leading-relaxed">{shown.description ? text(shown.description) : t('No description.')}</p>
        </div>
      </div>
      {variants.length > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <span className="text-[14px] text-[var(--j-ink-dim)]">{t('Variants')}</span>
          {variants.map((v) => (
            <button key={v} type="button" className="tld-button" aria-pressed={v === shown.id} onClick={() => nav.open(entry('item', v))}>
              {text(guide.items.get(v)!.name)}
            </button>
          ))}
        </div>
      )}
      {stats.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-6">
          {stats.map((s) => (
            <div key={s.label} className="border-b border-[var(--j-rule)] py-2">
              <dt className="text-[14px] text-[var(--j-ink-dim)]">{s.label}</dt>
              <dd className="text-[19px] font-semibold tabular-nums">{s.value}</dd>
            </div>
          ))}
        </dl>
      )}
      <Heading>{t('Where to find it')}</Heading>
      {found.length > 0 && <p className="mb-2 text-[16px]">{found.map((f) => text(f)).join(' · ')}</p>}
      <button type="button" className="tld-button" disabled={pinCount === 0} onClick={() => nav.showOnMap(text(item.name), pinOfItem(item))}>
        <MapPin className="size-4" aria-hidden="true" />
        {pinCount ? t('Show on the map ({{count}})', { count: pinCount }) : t('Not on the map')}
      </button>
      {made.length > 0 && (
        <>
          <Heading>{t('Made from')}</Heading>
          <ul className="grid gap-1">
            {made.map((r) => (
              <li key={r.id}>
                <EntryLink kind="recipe" id={r.id} on={on} nav={nav}>
                  {recipeName(guide, r.id)}
                </EntryLink>
              </li>
            ))}
          </ul>
        </>
      )}
      {usedIn.length > 0 && (
        <>
          <Heading>{t('Used for')}</Heading>
          <ul className="grid gap-1">
            {usedIn.map((r) => (
              <li key={r.id}>
                <EntryLink kind="recipe" id={r.id} on={on} nav={nav}>
                  {recipeName(guide, r.id)}
                </EntryLink>
              </li>
            ))}
          </ul>
        </>
      )}
      {note && (
        <>
          <Heading>{t('Note')}</Heading>
          <EntryLink kind="note" id={note.id} on={on} nav={nav}>
            {t('Read “{{title}}”', { title: text(note.title) })}
          </EntryLink>
        </>
      )}
    </Page>
  )
}

/** A loot pin's item, on its card. */
function ItemSection({ pin, data: guide, nav }: PinSectionProps<Guide>) {
  const item = itemOfPin(guide, pin)
  if (!item) return null
  const shown = guide.items.get(`GEAR_${pin.icon!.slice('game:item-'.length)}`) ?? item
  const stats = (shown.stats ?? []).slice(0, 3)
  return (
    <section className="grid gap-1.5 rounded-field bg-well px-3 py-2.5">
      <div className="flex items-center gap-2 text-small font-semibold text-ink-dim">
        <BookOpen className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{t('Field guide')}</span>
      </div>
      {shown.description && <p className="line-clamp-3">{guide.text(shown.description)}</p>}
      {(shown.weightKg !== undefined || stats.length > 0) && (
        <p className="text-small text-ink-dim tabular-nums">
          {[shown.weightKg !== undefined ? `${t('Weight')} ${shown.weightKg.toLocaleString()} ${t('kg')}` : null, ...stats.map((s) => `${guide.text(s.label)} ${typeof s.value === 'number' ? s.value.toLocaleString() : guide.text(s.value)}${s.unit ?? ''}`)].filter(Boolean).join(' · ')}
        </p>
      )}
      <button type="button" className="w-max cursor-pointer font-semibold underline-offset-2 hover:underline" onClick={() => nav.open(entry('item', shown.id))}>
        {t('Open in the field guide')}
      </button>
    </section>
  )
}

export const catalogPage = { id: 'catalog', title: 'Field guide', icon: BookOpen, kinds: ['item'], Component: Catalog }

const fieldGuide: AddonModule<Guide> = {
  data: guideData,
  About,
  pages: [catalogPage, starredPage],
  PinSection: ItemSection,
  search: (guide, query, on) => searchGuide(guide, query, on).filter((h) => parseEntry(h.entry)?.kind === 'item'),
}

export default fieldGuide
