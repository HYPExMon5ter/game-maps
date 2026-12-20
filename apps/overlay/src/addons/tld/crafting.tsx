// The Long Dark's crafting, cooking and safehouse furnishing recipes. The left page lists one
// kind's recipes, the right the recipe open: what it takes, with what, where and how long.
// Materials link to their items' entries, and an item's entry back to its recipes.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { Hammer } from 'lucide-react'
import { useMemo, useState } from 'react'
import { t } from '../../i18n'
import type { AddonModule, GuideNav, GuidePageProps } from '../types'
import { entry, parseEntry, recipeImage, recipeKind, recipeName, searchGuide } from './entries'
import { formatList, formatMinutes, formatNumber, formatWeight } from './format'
import { itemName, readable, stationName, type Guide, type GuideRecipe, type RecipeKind } from './guide'
import { Amounts, Book, Empty, EntryId, EntryLink, Fact, Facts, Heading, ItemLink, ItemLinks, OnePageBack, Page, StarButton, Thumb, twoDigits, guideData } from './Journal'
import { About } from './About'
import { starredPage } from './Starred'

const KINDS: RecipeKind[] = ['craft', 'cook', 'furnish']

/** What a recipe asks for besides materials and tools, as lines. */
export function requirements(recipe: GuideRecipe): string[] {
  const r = recipe.requires ?? {}
  // A cooking pot's recipe is learned from a recipe found in the world, not a blueprint.
  const unlock = recipe.kind === 'cook' ? t('Its recipe, found in the world') : t('Its blueprint, found in the world')
  return [r.light && t('Light to work by'), r.litFire && t('A lit fire'), r.unlock && unlock].filter((x): x is string => !!x)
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

/** Recipes of one kind by what they make. Those that make the same thing (Acorn Grounds from
 * cooked acorns, or from a large portion of them) say what each is made from. */
export function listRecipes(guide: Guide, kind: RecipeKind): { recipe: GuideRecipe; name: string; from: string | null }[] {
  const rows = [...guide.recipes.values()]
    .filter((r) => r.kind === kind)
    .map((r) => ({ recipe: r, name: recipeName(guide, r.id) }))
    .sort((a, b) => a.name.localeCompare(b.name))
  const counts = new Map<string, number>()
  for (const { name } of rows) counts.set(name, (counts.get(name) ?? 0) + 1)
  return rows.map((row) => {
    const inputs = (row.recipe.inputs ?? []).map((a) => itemName(guide, a.item))
    const from = (counts.get(row.name) ?? 0) > 1 && inputs.length > 0 ? t('from {{items}}', { items: formatList(inputs) }) : null
    return { ...row, from }
  })
}

function RecipeList({ guide, kinds, kind, onKind, open, nav }: { guide: Guide; kinds: RecipeKind[]; kind: RecipeKind; onKind: (k: RecipeKind) => void; open: string | null; nav: GuideNav }) {
  const recipes = useMemo(() => listRecipes(guide, kind), [guide, kind])
  return (
    <Page title={t('Recipes')}>
      <div className="tld-tabs mb-2" role="tablist" aria-label={t('Recipes')}>
        {kinds.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={k === kind} onClick={() => onKind(k)}>
            {recipeKind(k)}
          </button>
        ))}
      </div>
      {recipes.length === 0 && <Empty>{t('No recipes yet.')}</Empty>}
      {recipes.map(({ recipe: r, name, from }, i) => (
        <button key={r.id} type="button" className="tld-row" aria-current={r.id === open} onClick={() => nav.open(entry('recipe', r.id))}>
          <span className="tld-numeral">{twoDigits(i + 1)}</span>
          <Thumb src={recipeImage(guide, r)} />
          <span className="min-w-0 flex-1">
            <span className="block text-[17px] font-semibold">{name}</span>
            {from && <span className="block text-[15px] text-[var(--j-ink-dim)]">{from}</span>}
          </span>
          {(r.output.count ?? 1) > 1 && <span className="tabular-nums text-[var(--j-ink-dim)]">×{r.output.count}</span>}
        </button>
      ))}
    </Page>
  )
}

/** A skill by its id: a link to its entry. */
function SkillLink({ guide, id, on, nav }: { guide: Guide; id: string; on: ReadonlySet<string>; nav: GuideNav }) {
  const skill = guide.skills.get(id)
  return (
    <EntryLink kind="skill" id={id} on={on} nav={nav}>
      {skill ? guide.text(skill.name) : readable(id)}
    </EntryLink>
  )
}

function RecipePage({ gameId, guide, recipe, on, nav }: { gameId: string; guide: Guide; recipe: GuideRecipe; on: ReadonlySet<string>; nav: GuideNav }) {
  const item = recipe.output.item ? guide.items.get(recipe.output.item) : undefined
  const decoration = recipe.output.decoration ? guide.decorations.get(recipe.output.decoration) : undefined
  const name = recipeName(guide, recipe.id)
  const needs = requirements(recipe)
  const tools = recipe.tools ?? []
  const description = item?.description ?? decoration?.description
  const linked = on.has('tld-field-guide') ? item : undefined
  return (
    <Page
      title={name}
      foot={
        <>
          <OnePageBack onBack={() => nav.back() || nav.page('crafting')} />
          <EntryId id={recipe.output.item ?? recipe.output.decoration ?? recipe.id} />
          <StarButton gameId={gameId} entry={entry('recipe', recipe.id)} />
        </>
      }
    >
      {/* Furnishings have no description in the game: their picture alone. */}
      <div className={`tld-box mt-1 grid items-center gap-4 p-4 ${description || linked ? 'grid-cols-[minmax(110px,34%)_1fr]' : 'justify-items-center'}`}>
        <Thumb src={recipeImage(guide, recipe)} size={130} alt={name} />
        {(description || linked) && (
          <div className="min-w-0 border-l-[1.5px] border-[var(--j-rule)] pl-4">
            {description && <p className="text-[16px] leading-relaxed">{guide.text(description)}</p>}
            {linked && (
              <div className={description ? 'mt-2' : undefined}>
                <ItemLink guide={guide} id={linked.id} on={on} nav={nav} />
              </div>
            )}
          </div>
        )}
      </div>
      <Heading>{recipeKind(recipe.kind)}</Heading>
      <Facts>
        {recipe.minutes !== undefined && <Fact label={t('Takes')}>{formatMinutes(recipe.minutes)}</Fact>}
        {recipe.readyMinutes !== undefined && <Fact label={t('Done, before it burns')}>{formatMinutes(recipe.readyMinutes)}</Fact>}
        {recipe.station && <Fact label={t('Where')}>{stationName(guide, recipe.station)}</Fact>}
        {(recipe.output.count ?? 1) > 1 && <Fact label={t('Makes')}>{formatNumber(recipe.output.count ?? 1)}</Fact>}
        {decoration?.weightKg !== undefined && <Fact label={t('Weight')}>{formatWeight(decoration.weightKg)}</Fact>}
        {tools.length > 0 && (
          <Fact label={tools.length > 1 ? t('Tools (any one)') : t('Tool')}>
            <ItemLinks guide={guide} ids={tools} type="or" on={on} nav={nav} />
          </Fact>
        )}
        {needs.length > 0 && <Fact label={t('Needs')}>{needs.join(' · ')}</Fact>}
        {recipe.requires?.skill && (
          <Fact label={t('Skill used')}>
            <SkillLink guide={guide} id={recipe.requires.skill} on={on} nav={nav} />
            {recipe.requires.skillLevel !== undefined && <> · {t('Level {{level}}', { level: recipe.requires.skillLevel })}</>}
          </Fact>
        )}
        {recipe.improvesSkill && (
          <Fact label={t('Trains')}>
            <SkillLink guide={guide} id={recipe.improvesSkill} on={on} nav={nav} />
          </Fact>
        )}
      </Facts>
      {(recipe.inputs ?? []).length > 0 && (
        <>
          <Heading>{t('Materials')}</Heading>
          <Amounts guide={guide} amounts={recipe.inputs!} on={on} nav={nav} />
        </>
      )}
    </Page>
  )
}

export const craftingPage = { id: 'crafting', title: 'Crafting & cooking', icon: Hammer, kinds: ['recipe'], Component: Crafting }

const crafting: AddonModule<Guide> = {
  data: guideData,
  About,
  pages: [craftingPage, starredPage],
  search: searchGuide,
}

export default crafting
