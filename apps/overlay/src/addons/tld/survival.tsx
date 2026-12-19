// The Long Dark's survival reference: afflictions, risks and benefits and how to treat them,
// skills and what each level brings, and feats. The left page lists one kind, the right the
// entry open.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { HeartPulse } from 'lucide-react'
import { useMemo, useState } from 'react'
import { t } from '../../i18n'
import type { AddonModule, GuideNav, GuidePageProps } from '../types'
import { afflictionKind, afflictionTitle, entry, parseEntry, recipeName, searchGuide, type EntryKind } from './entries'
import { formatNumber, formatStat } from './format'
import type { AfflictionKind, Guide, GuideAffliction, GuideFeat, GuideSkill } from './guide'
import { Amounts, Book, Empty, EntryId, EntryLink, Fact, Facts, Heading, ItemLink, ItemLinks, OnePageBack, Page, roman, StarButton, Thumb, twoDigits, guideData } from './Journal'
import { About } from './About'
import { starredPage } from './Starred'

type Kind = Extract<EntryKind, 'affliction' | 'skill' | 'feat'>

const KIND_ORDER: Kind[] = ['affliction', 'skill', 'feat']
const AFFLICTION_ORDER: AfflictionKind[] = ['affliction', 'risk', 'beneficial']

function kindTitle(kind: Kind): string {
  if (kind === 'affliction') return t('Afflictions')
  if (kind === 'skill') return t('Skills')
  return t('Feats')
}

/** The headings afflictions are listed under. */
function afflictionGroup(kind: AfflictionKind): string {
  if (kind === 'risk') return t('Risks')
  if (kind === 'beneficial') return t('Benefits')
  return t('Afflictions')
}

type Listed = GuideAffliction | GuideSkill | GuideFeat

/** What an affliction, skill or feat is called. */
function listedName(guide: Guide, x: Listed): string {
  return guide.afflictions.get(x.id) === x ? afflictionTitle(guide, x as GuideAffliction) : guide.text(x.name)
}

function listOf(guide: Guide, kind: Kind): Listed[] {
  const map = kind === 'affliction' ? guide.afflictions : kind === 'skill' ? guide.skills : guide.feats
  return [...map.values()].sort((a, b) => listedName(guide, a).localeCompare(listedName(guide, b)))
}

function Survival({ game, data: guide, entry: open, on, nav }: GuidePageProps<Guide>) {
  const opened = parseEntry(open)
  const kinds = useMemo(() => KIND_ORDER.filter((k) => listOf(guide, k).length > 0), [guide])
  const openKind = opened && (KIND_ORDER as string[]).includes(opened.kind) ? (opened.kind as Kind) : null
  const [picked, setPicked] = useState<{ kind: Kind; for: string | null } | null>(null)
  const kind = (picked && picked.for === open ? picked.kind : openKind) ?? kinds[0] ?? 'affliction'
  const id = openKind ? opened!.id : null
  const right = (() => {
    if (openKind === 'affliction' && id && guide.afflictions.has(id)) return <AfflictionPage guide={guide} affliction={guide.afflictions.get(id)!} gameId={game.id} on={on} nav={nav} />
    if (openKind === 'skill' && id && guide.skills.has(id)) return <SkillPage guide={guide} skill={guide.skills.get(id)!} gameId={game.id} on={on} nav={nav} />
    if (openKind === 'feat' && id && guide.feats.has(id)) return <FeatPage guide={guide} feat={guide.feats.get(id)!} gameId={game.id} nav={nav} />
    return null
  })()
  return (
    <Book
      show={right ? 'right' : 'left'}
      left={<EntryList guide={guide} kinds={kinds} kind={kind} onKind={(k) => setPicked({ kind: k, for: open })} open={open} nav={nav} />}
      right={
        right ?? (
          <Page title={kindTitle(kind)}>
            <p className="mt-2 text-[17px] text-[var(--j-ink-dim)]">{t('Pick an entry to read about it.')}</p>
          </Page>
        )
      }
    />
  )
}

function EntryList({ guide, kinds, kind, onKind, open, nav }: { guide: Guide; kinds: Kind[]; kind: Kind; onKind: (k: Kind) => void; open: string | null; nav: GuideNav }) {
  // Afflictions under their kinds (afflictions, risks, benefits); the rest in one list.
  const groups = useMemo(() => {
    const list = listOf(guide, kind)
    if (kind !== 'affliction') return [{ title: null, list }]
    return AFFLICTION_ORDER.map((k) => ({ title: afflictionGroup(k), list: list.filter((a) => ((a as GuideAffliction).kind ?? 'affliction') === k) })).filter((g) => g.list.length > 0)
  }, [guide, kind])
  let n = 0
  return (
    <Page title={t('Survival')}>
      <div className="tld-tabs mb-2" role="tablist" aria-label={t('Survival')}>
        {kinds.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={k === kind} onClick={() => onKind(k)}>
            {kindTitle(k)}
          </button>
        ))}
      </div>
      {groups.every((g) => g.list.length === 0) && <Empty>{t('Nothing here yet.')}</Empty>}
      {groups.map(({ title, list }) => (
        <div key={title ?? ''}>
          {title && groups.length > 1 && <Heading>{title}</Heading>}
          {list.map((x) => {
            const key = entry(kind, x.id)
            return (
              <button key={x.id} type="button" className="tld-row" aria-current={key === open} onClick={() => nav.open(key)}>
                <span className="tld-numeral">{twoDigits(++n)}</span>
                {x.icon && <Thumb src={guide.image(x.icon)} size={40} mono={kind !== 'feat'} />}
                <span className="min-w-0 flex-1 text-[17px] font-semibold">{listedName(guide, x)}</span>
              </button>
            )
          })}
        </div>
      ))}
    </Page>
  )
}

function Foot({ gameId, kind, id, nav }: { gameId: string; kind: Kind; id: string; nav: GuideNav }) {
  return (
    <>
      <OnePageBack onBack={() => nav.back() || nav.page('survival')} />
      <EntryId id={id} />
      <StarButton gameId={gameId} entry={entry(kind, id)} />
    </>
  )
}

function Intro({ guide, icon, description, label, mono = false }: { guide: Guide; icon?: string; description?: string; label?: string; mono?: boolean }) {
  return (
    <div className="tld-box mt-1 flex items-center gap-4 p-4">
      {icon && <Thumb src={guide.image(icon)} size={88} mono={mono} />}
      <div className="min-w-0">
        {label && <p className="text-[14px] font-semibold tracking-wide text-[var(--j-accent)] uppercase">{label}</p>}
        <p className="text-[16px] leading-relaxed">{description ? guide.text(description) : t('The game has no description for it.')}</p>
      </div>
    </div>
  )
}

/** A list of text keys, or items (`GEAR_...`) that link to their entries. */
function Mixed({ guide, keys, on, nav }: { guide: Guide; keys: string[]; on: ReadonlySet<string>; nav: GuideNav }) {
  return (
    <ul className="grid gap-1">
      {keys.map((key) => (
        <li key={key} className="border-b border-[var(--j-rule)] py-1.5 text-[16px]">
          {guide.items.has(key) || guide.variantOf.has(key) || /^GEAR_/.test(key) ? <ItemLink guide={guide} id={key} on={on} nav={nav} /> : guide.text(key)}
        </li>
      ))}
    </ul>
  )
}

function AfflictionPage({ guide, affliction: a, gameId, on, nav }: { guide: Guide; affliction: GuideAffliction; gameId: string; on: ReadonlySet<string>; nav: GuideNav }) {
  const stats = a.stats ?? []
  return (
    <Page title={afflictionTitle(guide, a)} foot={<Foot gameId={gameId} kind="affliction" id={a.id} nav={nav} />}>
      <Intro guide={guide} icon={a.icon} description={a.description} label={afflictionKind(a.kind)} mono />
      {stats.length > 0 && (
        <dl className="mt-3 grid grid-cols-2 gap-x-6">
          {stats.map((s) => (
            <div key={s.id ?? s.label} className="border-b border-[var(--j-rule)] py-2">
              <dt className="text-[14px] text-[var(--j-ink-dim)]">{guide.text(s.label)}</dt>
              <dd className="text-[19px] font-semibold tabular-nums">{formatStat(guide, s)}</dd>
            </div>
          ))}
        </dl>
      )}
      {(a.causes ?? []).length > 0 && (
        <>
          <Heading>{t('Causes')}</Heading>
          <Mixed guide={guide} keys={a.causes!} on={on} nav={nav} />
        </>
      )}
      {(a.treatment ?? []).length > 0 && (
        <>
          <Heading>{t('Treatment')}</Heading>
          <Mixed guide={guide} keys={a.treatment!} on={on} nav={nav} />
        </>
      )}
      {(a.remedies ?? []).length > 0 && (
        <>
          <Heading>{t('Remedy')}</Heading>
          <Amounts guide={guide} amounts={a.remedies!} on={on} nav={nav} />
        </>
      )}
      {(a.alternateRemedies ?? []).length > 0 && (
        <>
          <Heading>{t('Or instead')}</Heading>
          <Amounts guide={guide} amounts={a.alternateRemedies!} on={on} nav={nav} />
        </>
      )}
    </Page>
  )
}

function SkillPage({ guide, skill: s, gameId, on, nav }: { guide: Guide; skill: GuideSkill; gameId: string; on: ReadonlySet<string>; nav: GuideNav }) {
  const levels = [...(s.levels ?? [])].sort((a, b) => a.level - b.level)
  const books = guide.books.get(s.id) ?? []
  const recipes = on.has('tld-crafting') ? (guide.trainedBy.get(s.id) ?? []) : []
  const art = guide.image(s.art)
  return (
    <Page title={guide.text(s.name)} foot={<Foot gameId={gameId} kind="skill" id={s.id} nav={nav} />}>
      {art ? (
        <div className={`tld-box mt-1 grid items-center gap-4 p-4 ${s.description ? 'grid-cols-[minmax(140px,40%)_1fr]' : 'justify-items-center'}`}>
          <img className={`tld-art ${s.description ? '' : 'max-w-[360px]'}`} src={art} alt="" loading="lazy" draggable={false} />
          {s.description && <p className="min-w-0 text-[16px] leading-relaxed">{guide.text(s.description)}</p>}
        </div>
      ) : (
        <Intro guide={guide} icon={s.icon} description={s.description} mono />
      )}
      {levels.length > 0 && <Heading>{t('Levels')}</Heading>}
      {levels.map((l) => (
        <div key={l.level} className="grid grid-cols-[3rem_1fr] gap-3 border-b border-[var(--j-rule)] py-2.5">
          <span className="tld-heading text-[22px] leading-none" title={t('Level {{level}}', { level: l.level })}>
            {roman(l.level)}
          </span>
          <div className="min-w-0">
            <p className="flex flex-wrap items-baseline justify-between gap-x-3">
              {l.name && <span className="text-[17px] font-semibold">{guide.text(l.name)}</span>}
              {l.points !== undefined && <span className="text-[14px] text-[var(--j-ink-dim)] tabular-nums">{t('{{count}} points', { count: formatNumber(l.points) })}</span>}
            </p>
            {/* The game writes a level's benefits one to a line. */}
            <ul className="grid list-disc gap-0.5 pl-5 text-[16px] marker:text-[var(--j-accent)]">
              {(l.benefits ?? [])
                .flatMap((b) => guide.text(b).split('\n'))
                .filter((line) => line.trim())
                .map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
            </ul>
            {l.description && <p className="mt-1 text-[15px] text-[var(--j-ink-dim)] italic">{guide.text(l.description)}</p>}
          </div>
        </div>
      ))}
      {(books.length > 0 || recipes.length > 0) && (
        <>
          <Heading>{t('Training')}</Heading>
          <Facts>
            {books.length > 0 && (
              <Fact label={t('Books')}>
                <ItemLinks guide={guide} ids={books.map((b) => b.id)} on={on} nav={nav} />
              </Fact>
            )}
            {recipes.length > 0 && (
              <Fact label={t('Crafting')}>
                {recipes.map((r, i) => (
                  <span key={r.id}>
                    {i > 0 && ' · '}
                    <EntryLink kind="recipe" id={r.id} on={on} nav={nav}>
                      {recipeName(guide, r.id)}
                    </EntryLink>
                  </span>
                ))}
              </Fact>
            )}
          </Facts>
        </>
      )}
    </Page>
  )
}

function FeatPage({ guide, feat: f, gameId, nav }: { guide: Guide; feat: GuideFeat; gameId: string; nav: GuideNav }) {
  const { text, english } = guide
  // Most feats' descriptions are their requirement and benefit run together: the benefit is said
  // first then, and once. English tells which (translations word them a little differently).
  const repeats = !!f.description && !!f.requirement && !!f.benefit && english(f.description).includes(english(f.requirement)) && english(f.description).includes(english(f.benefit))
  return (
    <Page title={text(f.name)} foot={<Foot gameId={gameId} kind="feat" id={f.id} nav={nav} />}>
      <Intro guide={guide} icon={f.icon} description={repeats ? f.benefit : f.description} />
      {f.requirement && (
        <>
          <Heading>{t('How to earn it')}</Heading>
          <p className="text-[16px]">{text(f.requirement)}</p>
        </>
      )}
      {f.benefit && !repeats && (
        <>
          <Heading>{t('What it gives')}</Heading>
          <p className="text-[16px]">{guide.text(f.benefit)}</p>
        </>
      )}
    </Page>
  )
}

export const survivalPage = { id: 'survival', title: 'Survival', icon: HeartPulse, kinds: ['affliction', 'skill', 'feat'], Component: Survival }

const survival: AddonModule<Guide> = {
  data: guideData,
  About,
  pages: [survivalPage, starredPage],
  search: (guide, query, on) => searchGuide(guide, query, on).filter((h) => ['affliction', 'skill', 'feat'].includes(parseEntry(h.entry)?.kind ?? '')),
}

export default survival
