// The Long Dark's crafting, cooking and safehouse furnishing recipes. The left page lists one
// kind's recipes, the right the recipe open: what it takes, with what, where and how long.
// Materials link to their items' entries, and an item's entry back to its recipes.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { Clock, Hammer, MapPin } from 'lucide-react'
import { useMemo, useState } from 'react'
import { t } from '../../i18n'
import type { AddonModule, GuidePageProps } from '../types'
import { entry, parseEntry, recipeKind, recipeName, searchGuide } from './entries'
import { duration, readable, type Guide, type GuideRecipe, type RecipeKind } from './guide'
import { Book, Empty, EntryId, Heading, ItemLink, OnePageBack, Page, StarButton, Thumb, twoDigits, guideData } from './Journal'
import { About } from './About'
import { starredPage } from './Starred'

const KINDS: RecipeKind[] = ['craft', 'cook', 'furnish']

/** Where a recipe is made: the game's station, by its id in the guide. */
export function stationName(guide: Guide, station: string): string {
  switch (station.toLowerCase().replace(/[\s_-]/g, '')) {
    case 'workbench':
      return t('Workbench')
    case 'forge':
      return t('Forge')
    case 'fire':
      return t('Fire')
    case 'stove':
      return t('Stove')
    case 'ammoworkbench':
    case 'ammunitionworkbench':
      return t('Ammunition workbench')
    case 'milling':
    case 'millingmachine':
      return t('Milling machine')
    case 'inventory':
    case 'anywhere':
      return t('Anywhere')
  }
  return guide.hasText(station) ? guide.text(station) : readable(station)
}

/** "1 h 30 min" */
export function formatMinutes(minutes: number): string {
  const { hours, minutes: rest } = duration(minutes)
  if (!hours) return t('{{minutes}} min', { minutes: rest })
  return rest ? t('{{hours}} h {{minutes}} min', { hours, minutes: rest }) : t('{{hours}} h', { hours })
}

/** What a recipe asks of the player (a skill's level...), as lines. */
export function requirements(guide: Guide, requires: GuideRecipe['requires']): string[] {
  if (!requires) return []
  const { skill, level, ...rest } = requires
  const lines: string[] = []
  if (typeof skill === 'string') {
    const known = [...guide.skills.values()].find((s) => s.id === skill || guide.english(s.name) === skill || s.id === `Skill_${skill}`)
    const name = known ? guide.text(known.name) : guide.hasText(skill) ? guide.text(skill) : readable(skill)
    lines.push(typeof level === 'number' ? t('{{skill}} level {{level}}', { skill: name, level }) : name)
  }
  for (const [key, value] of Object.entries(rest)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') lines.push(`${guide.hasText(key) ? guide.text(key) : readable(key)}: ${typeof value === 'string' && guide.hasText(value) ? guide.text(value) : String(value)}`)
  }
  return lines
}

function Crafting({ game, data: guide, entry: open, on, nav }: GuidePageProps<Guide>) {
  const opened = parseEntry(open)
  const recipe = opened?.kind === 'recipe' ? guide.recipes.get(opened.id) : undefined
  const kinds = useMemo(() => KINDS.filter((k) => [...guide.recipes.values()].some((r) => r.kind === k)), [guide])
  const [picked, setPicked] = useState<{ kind: RecipeKind; for: string | null } | null>(null)
  const kind = (picked && picked.for === open ? picked.kind : recipe?.kind) ?? kinds[0] ?? 'craft'
  return (
    <Book
      show={recipe ? 'right' : 'left'}
      left={<RecipeList guide={guide} kinds={kinds} kind={kind} onKind={(k) => setPicked({ kind: k, for: open })} open={recipe?.id ?? null} nav={nav} />}
      right={
        recipe ? (
          <RecipePage key={recipe.id} gameId={game.id} guide={guide} recipe={recipe} on={on} nav={nav} />
        ) : (
          <Page title={recipeKind(kind)}>
            <p className="mt-2 text-[17px] text-[var(--j-ink-dim)]">{t('Pick a recipe to see what it takes.')}</p>
          </Page>
        )
      }
    />
  )
}

function RecipeList({ guide, kinds, kind, onKind, open, nav }: { guide: Guide; kinds: RecipeKind[]; kind: RecipeKind; onKind: (k: RecipeKind) => void; open: string | null; nav: GuidePageProps<Guide>['nav'] }) {
  // Furnishings under their groups, the rest by name.
  const groups = useMemo(() => {
    const list = [...guide.recipes.values()].filter((r) => r.kind === kind).sort((a, b) => recipeName(guide, a.id).localeCompare(recipeName(guide, b.id)))
    const by = new Map<string, GuideRecipe[]>()
    for (const r of list) {
      const group = kind === 'furnish' && r.group ? r.group : ''
      by.set(group, [...(by.get(group) ?? []), r])
    }
    return [...by.entries()].sort(([a], [b]) => guide.text(a).localeCompare(guide.text(b)))
  }, [guide, kind])
  let n = 0
  return (
    <Page title={t('Recipes')}>
      <div className="tld-tabs mb-2" role="tablist" aria-label={t('Recipes')}>
        {kinds.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={k === kind} onClick={() => onKind(k)}>
            {recipeKind(k)}
          </button>
        ))}
      </div>
      {groups.length === 0 && <Empty>{t('No recipes yet.')}</Empty>}
      {groups.map(([group, recipes]) => (
        <div key={group}>
          {group && <Heading>{guide.hasText(group) ? guide.text(group) : readable(group)}</Heading>}
          {recipes.map((r) => (
            <button key={r.id} type="button" className="tld-row" aria-current={r.id === open} onClick={() => nav.open(entry('recipe', r.id))}>
              <span className="tld-numeral">{twoDigits(++n)}</span>
              <Thumb src={guide.image(r.image ?? guide.items.get(r.output.item)?.image)} />
              <span className="min-w-0 flex-1 text-[17px] font-semibold">{recipeName(guide, r.id)}</span>
              {(r.output.count ?? 1) > 1 && <span className="tabular-nums text-[var(--j-ink-dim)]">×{r.output.count}</span>}
            </button>
          ))}
        </div>
      ))}
    </Page>
  )
}

function RecipePage({ gameId, guide, recipe, on, nav }: { gameId: string; guide: Guide; recipe: GuideRecipe; on: ReadonlySet<string>; nav: GuidePageProps<Guide>['nav'] }) {
  const out = guide.items.get(recipe.output.item)
  const name = recipeName(guide, recipe.id)
  const needs = requirements(guide, recipe.requires)
  return (
    <Page
      title={name}
      foot={
        <>
          <OnePageBack onBack={() => nav.back() || nav.page('crafting')} />
          <EntryId id={recipe.output.item} />
          <StarButton gameId={gameId} entry={entry('recipe', recipe.id)} />
        </>
      }
    >
      <div className="tld-box mt-1 grid grid-cols-[minmax(110px,34%)_1fr] items-center gap-4 p-4">
        <Thumb src={guide.image(recipe.image ?? out?.image)} size={130} alt={name} />
        <div className="min-w-0 border-l-[1.5px] border-[var(--j-rule)] pl-4">
          <p className="text-[16px] leading-relaxed">{out?.description ? guide.text(out.description) : recipe.group ? (guide.hasText(recipe.group) ? guide.text(recipe.group) : readable(recipe.group)) : recipeKind(recipe.kind)}</p>
          {out && on.has('tld-field-guide') && (
            <div className="mt-2">
              <ItemLink guide={guide} id={out.id} on={on} nav={nav} />
            </div>
          )}
        </div>
      </div>
      <Heading>{recipeKind(recipe.kind)}</Heading>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 border-b border-[var(--j-rule)] pb-2 text-[16px]">
        {recipe.minutes !== undefined && (
          <span className="flex items-center gap-1.5 tabular-nums">
            <Clock className="size-4" aria-hidden="true" /> {formatMinutes(recipe.minutes)}
          </span>
        )}
        {recipe.station && (
          <span className="flex items-center gap-1.5">
            <MapPin className="size-4" aria-hidden="true" /> {stationName(guide, recipe.station)}
          </span>
        )}
        {(recipe.output.count ?? 1) > 1 && <span className="tabular-nums">{t('Makes {{count}}', { count: recipe.output.count ?? 1 })}</span>}
      </div>
      {(recipe.inputs ?? []).length > 0 && (
        <ul className="mt-1">
          {recipe.inputs!.map((input) => (
            <li key={input.item} className="flex items-baseline justify-between gap-4 border-b border-[var(--j-rule)] py-1.5 text-[16px]">
              <ItemLink guide={guide} id={input.item} on={on} nav={nav} />
              <span className="font-semibold tabular-nums">{input.count ?? 1}</span>
            </li>
          ))}
        </ul>
      )}
      {(recipe.tools ?? []).length > 0 && (
        <p className="mt-3 text-[16px]">
          <span className="text-[var(--j-ink-dim)]">{t('Tools')}: </span>
          {recipe.tools!.map((tool, i) => (
            <span key={tool}>
              {i > 0 && ', '}
              <ItemLink guide={guide} id={tool} on={on} nav={nav} />
            </span>
          ))}
        </p>
      )}
      {needs.length > 0 && (
        <p className="mt-2 text-[16px]">
          <span className="text-[var(--j-ink-dim)]">{t('Needs')}: </span>
          {needs.join(' · ')}
        </p>
      )}
    </Page>
  )
}

export const craftingPage = { id: 'crafting', title: 'Crafting & cooking', icon: Hammer, kinds: ['recipe'], Component: Crafting }

const crafting: AddonModule<Guide> = {
  data: guideData,
  About,
  pages: [craftingPage, starredPage],
  search: (guide, query, on) => searchGuide(guide, query, on).filter((h) => parseEntry(h.entry)?.kind === 'recipe'),
}

export default crafting
