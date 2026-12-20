// The Long Dark's field guide: every item, as a catalog in an open journal. The left page is the
// index or a category's items, the right the item open: its picture, what it is, its numbers,
// its variants, where it's found (and its pins on the map), what it's made from and used in.
// Loot pins show their item's entry on their card.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { ArrowLeft, BookOpen, Flame, HeartPulse, Layers, MapPin, Package, Shirt, Utensils, Wrench, type LucideIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { t } from '../../i18n'
import { useGameSetting } from '../../settings/store'
import { useStore } from '../../state/store'
import type { AddonModule, GuidePageProps, PinSectionProps } from '../types'
import type { GuideNav } from '../types'
import { describe, entry, parseEntry, pinOfItem, recipeKind, recipeName, itemOfPin, searchGuide } from './entries'
import { formatAmount, formatList, formatMinutes, formatNumber, formatStat, formatValue, formatWeight, isFlag, listParts } from './format'
import { categoryName, categoryTree, difficultyName, itemName, itemsIn, pageItem, readable, type Guide, type GuideItem, type GuideRecipe } from './guide'
import { AmountList, Book, Empty, EntryId, EntryLink, Fact, Facts, Heading, ItemLink, ItemLinks, OnePageBack, Page, roman, StarButton, Thumb, twoDigits, guideData } from './Journal'
import { About } from './About'
import { starredPage } from './Starred'

/** The game's inventory filters, each with a picture; others get a box. */
const CATEGORY_ICONS: Record<string, LucideIcon> = {
  food: Utensils,
  clothing: Shirt,
  material: Layers,
  tool: Wrench,
  firstaid: HeartPulse,
  firestarting: Flame,
}

const categoryIcon = (id: string): LucideIcon => CATEGORY_ICONS[id] ?? Package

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
      const list = by.get(key)
      if (list) list.push(item)
      else by.set(key, [item])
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

/** Where an item isn't, when some difficulties leave it out: "Not in Interloper or Misery". */
export function notInText(guide: Guide, item: GuideItem): string | null {
  if (!item.notIn?.length) return null
  return t('Not in {{difficulties}}', { difficulties: formatList(item.notIn.map((d) => difficultyName(guide, d)), 'or') })
}

/** A recipe that makes an item, by what goes into it: "Crafting: Roasted Acorns ×4". */
function MadeFrom({ guide, recipe, on, nav }: { guide: Guide; recipe: GuideRecipe; on: ReadonlySet<string>; nav: GuideNav }) {
  const inputs = (recipe.inputs ?? []).map((i) => `${itemName(guide, i.item)} ${formatAmount(i)}`).join(', ')
  return (
    <EntryLink kind="recipe" id={recipe.id} on={on} nav={nav}>
      {inputs ? `${recipeKind(recipe.kind)}: ${inputs}` : recipeKind(recipe.kind)}
    </EntryLink>
  )
}

function ItemPage({ gameId, guide, item, shown, on, nav }: { gameId: string; guide: Guide; item: GuideItem; shown: GuideItem; on: ReadonlySet<string>; nav: GuideNav }) {
  const { text } = guide
  // The game names variants alike (a flask's colours): only those that look different are worth
  // picking, by their picture.
  const variants = useMemo(() => {
    const seen = new Set<string>()
    return [item.id, ...(item.variants ?? [])].filter((v) => {
      const image = guide.items.get(v)?.image
      if (!image || seen.has(image)) return false
      seen.add(image)
      return true
    })
  }, [guide, item])
  const gamePins = useStore((s) => s.gamePins)
  const match = useMemo(() => pinOfItem(guide, item), [guide, item])
  const pinCount = useMemo(() => gamePins.filter(match).length, [gamePins, match])
  const crafting = on.has('tld-crafting')
  const made = crafting ? (guide.recipesFor.get(shown.id) ?? []) : []
  const usedIn = crafting ? (guide.recipesUsing.get(shown.id) ?? []) : []
  const note = on.has('tld-notes') ? guide.notesIn.get(shown.id) : undefined
  const treats = on.has('tld-survival') ? (guide.treats.get(shown.id) ?? []) : []
  const harvestedFrom = guide.harvestedFrom.get(shown.id) ?? []
  const repairs = guide.repairs.get(shown.id) ?? []
  const curedFrom = guide.curedFrom.get(shown.id) ?? []
  const all = shown.stats ?? []
  const stats = [...(shown.weightKg !== undefined ? [{ label: t('Weight'), value: formatWeight(shown.weightKg) }] : []), ...all.filter((s) => !isFlag(s)).map((s) => ({ label: text(s.label), value: formatStat(guide, s) }))]
  const flags = all.filter(isFlag).map((s) => text(s.label))
  const notIn = notInText(guide, shown)
  const { harvest, repair, becomes, skill } = shown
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
      {notIn && <p className="mt-3 text-[15px] font-semibold text-[var(--j-accent)]">{notIn}</p>}
      {variants.length > 1 && (
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[14px] text-[var(--j-ink-dim)]">{t('Variants')}</span>
          {variants.map((v, i) => {
            const label = t('Variant {{number}}', { number: i + 1 })
            return (
              <button key={v} type="button" className="tld-button tld-variant" aria-pressed={v === shown.id} aria-label={label} title={label} onClick={() => nav.open(entry('item', v))}>
                <Thumb src={guide.image(guide.items.get(v)!.image)} size={36} />
              </button>
            )
          })}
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
      {flags.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-2">
          {flags.map((f) => (
            <li key={f} className="tld-tag">
              {f}
            </li>
          ))}
        </ul>
      )}
      <Heading>{t('Where to find it')}</Heading>
      <button type="button" className="tld-button" disabled={pinCount === 0} onClick={() => nav.showOnMap(text(item.name), match)}>
        <MapPin className="size-4" aria-hidden="true" />
        {pinCount ? t('Show on the map ({{count}})', { count: pinCount }) : t('Not on the map')}
      </button>
      {(harvestedFrom.length > 0 || curedFrom.length > 0) && (
        <Facts>
          {harvestedFrom.length > 0 && (
            <Fact label={t('Harvested from')}>
              <ItemLinks guide={guide} ids={harvestedFrom.map((i) => i.id)} on={on} nav={nav} />
            </Fact>
          )}
          {curedFrom.length > 0 && (
            <Fact label={t('Cured from')}>
              <ItemLinks guide={guide} ids={curedFrom.map((i) => i.id)} on={on} nav={nav} />
            </Fact>
          )}
        </Facts>
      )}
      {becomes && (
        <>
          <Heading>{t('Curing')}</Heading>
          <Facts>
            <Fact label={t('Cures into')}>
              <ItemLink guide={guide} id={becomes.item} on={on} nav={nav} />
            </Fact>
            {becomes.days !== undefined && <Fact label={t('Takes')}>{t('{{count}} days', { count: formatNumber(becomes.days) })}</Fact>}
            {becomes.indoors && <Fact label={t('Where')}>{t('Indoors')}</Fact>}
          </Facts>
        </>
      )}
      {skill && (
        <>
          <Heading>{t('Reading')}</Heading>
          <Facts>
            <Fact label={t('Trains')}>
              <EntryLink kind="skill" id={skill} on={on} nav={nav}>
                {guide.skills.has(skill) ? text(guide.skills.get(skill)!.name) : readable(skill)}
              </EntryLink>
            </Fact>
          </Facts>
        </>
      )}
      {harvest && (harvest.yields ?? []).length > 0 && (
        <>
          <Heading>{t('Harvest')}</Heading>
          <Facts>
            <Fact label={t('Gives')}>
              <AmountList guide={guide} amounts={harvest.yields!} on={on} nav={nav} />
            </Fact>
            {harvest.minutes !== undefined && <Fact label={t('Takes')}>{formatMinutes(harvest.minutes)}</Fact>}
            {(harvest.tools ?? []).length > 0 && (
              <Fact label={harvest.tools!.length > 1 ? t('Tools (any one)') : t('Tool')}>
                <ItemLinks guide={guide} ids={harvest.tools!} type="or" on={on} nav={nav} />
              </Fact>
            )}
          </Facts>
        </>
      )}
      {repair && (
        <>
          <Heading>{t('Repair')}</Heading>
          <Facts>
            {repair.minutes !== undefined && <Fact label={t('Takes')}>{formatMinutes(repair.minutes)}</Fact>}
            {repair.condition !== undefined && <Fact label={t('Restores')}>{t('{{value}} condition', { value: formatValue(repair.condition, '%') })}</Fact>}
            {(repair.tools ?? []).length > 0 && (
              <Fact label={repair.tools!.length > 1 ? t('Tools (any one)') : t('Tool')}>
                <ItemLinks guide={guide} ids={repair.tools!} type="or" on={on} nav={nav} />
              </Fact>
            )}
            {(repair.inputs ?? []).length > 0 && (
              <Fact label={t('Uses')}>
                <AmountList guide={guide} amounts={repair.inputs!} on={on} nav={nav} />
              </Fact>
            )}
          </Facts>
        </>
      )}
      {treats.length > 0 && (
        <>
          <Heading>{t('Treats')}</Heading>
          <p className="text-[16px]">
            {listParts(treats.length).map((part, i) =>
              typeof part === 'number' ? (
                <EntryLink key={treats[part].id} kind="affliction" id={treats[part].id} on={on} nav={nav}>
                  {text(treats[part].name)}
                </EntryLink>
              ) : (
                <span key={`s${i}`}>{part}</span>
              ),
            )}
          </p>
        </>
      )}
      {made.length > 0 && (
        <>
          <Heading>{t('Made from')}</Heading>
          <ul className="grid gap-1">
            {made.map((r) => (
              <li key={r.id}>
                <MadeFrom guide={guide} recipe={r} on={on} nav={nav} />
              </li>
            ))}
          </ul>
        </>
      )}
      {usedIn.length > 0 && (
        <>
          <Heading>{t('Used for')}</Heading>
          <p className="text-[16px] leading-relaxed">
            {usedIn.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ' · '}
                <EntryLink kind="recipe" id={r.id} on={on} nav={nav}>
                  {recipeName(guide, r.id)}
                </EntryLink>
              </span>
            ))}
          </p>
        </>
      )}
      {repairs.length > 0 && (
        <>
          <Heading>{t('Repairs')}</Heading>
          <p className="text-[16px] leading-relaxed">
            <ItemLinks guide={guide} ids={repairs.map((i) => i.id)} on={on} nav={nav} />
          </p>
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
  // The variant the pin is of, where its picture says which.
  const shown = (pin.icon && guide.items.get(`GEAR_${pin.icon.slice('game:item-'.length)}`)) || item
  const stats = (shown.stats ?? []).filter((s) => !isFlag(s)).slice(0, 3)
  const notIn = notInText(guide, shown)
  return (
    <section className="grid gap-1.5 rounded-field bg-well px-3 py-2.5">
      <div className="flex items-center gap-2 text-small font-semibold text-ink-dim">
        <BookOpen className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{t('Field guide')}</span>
      </div>
      {shown.description && <p className="line-clamp-3">{guide.text(shown.description)}</p>}
      {(shown.weightKg !== undefined || stats.length > 0) && (
        <p className="text-small text-ink-dim tabular-nums">
          {[shown.weightKg !== undefined ? `${t('Weight')} ${formatWeight(shown.weightKg)}` : null, ...stats.map((s) => `${guide.text(s.label)} ${formatStat(guide, s)}`)].filter(Boolean).join(' · ')}
        </p>
      )}
      {notIn && <p className="text-small font-semibold">{notIn}</p>}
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
  // The same for each of the guide's add-ons: it finds the entries of all that are on.
  search: searchGuide,
}

export default fieldGuide
