// The Long Dark's survival reference: afflictions and how to treat them, skills and what each
// level brings, and feats. The left page lists one kind, the right the entry open.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { HeartPulse } from 'lucide-react'
import { useMemo, useState } from 'react'
import { t } from '../../i18n'
import type { AddonModule, GuidePageProps } from '../types'
import { entry, parseEntry, searchGuide, type EntryKind } from './entries'
import type { Guide, GuideAffliction, GuideFeat, GuideSkill } from './guide'
import { Book, Empty, EntryId, Heading, ItemLink, OnePageBack, Page, roman, StarButton, Thumb, twoDigits, guideData } from './Journal'
import { About } from './About'
import { starredPage } from './Starred'

type Kind = Extract<EntryKind, 'affliction' | 'skill' | 'feat'>

const KIND_ORDER: Kind[] = ['affliction', 'skill', 'feat']

function kindTitle(kind: Kind): string {
  if (kind === 'affliction') return t('Afflictions')
  if (kind === 'skill') return t('Skills')
  return t('Feats')
}

function listOf(guide: Guide, kind: Kind): (GuideAffliction | GuideSkill | GuideFeat)[] {
  const map = kind === 'affliction' ? guide.afflictions : kind === 'skill' ? guide.skills : guide.feats
  return [...map.values()].sort((a, b) => guide.text(a.name).localeCompare(guide.text(b.name)))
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
    if (openKind === 'skill' && id && guide.skills.has(id)) return <SkillPage guide={guide} skill={guide.skills.get(id)!} gameId={game.id} nav={nav} />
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

function EntryList({ guide, kinds, kind, onKind, open, nav }: { guide: Guide; kinds: Kind[]; kind: Kind; onKind: (k: Kind) => void; open: string | null; nav: GuidePageProps<Guide>['nav'] }) {
  const list = useMemo(() => listOf(guide, kind), [guide, kind])
  return (
    <Page title={t('Survival')}>
      <div className="tld-tabs mb-2" role="tablist" aria-label={t('Survival')}>
        {kinds.map((k) => (
          <button key={k} type="button" role="tab" aria-selected={k === kind} onClick={() => onKind(k)}>
            {kindTitle(k)}
          </button>
        ))}
      </div>
      {list.length === 0 && <Empty>{t('Nothing here yet.')}</Empty>}
      {list.map((x, i) => {
        const key = entry(kind, x.id)
        return (
          <button key={x.id} type="button" className="tld-row" aria-current={key === open} onClick={() => nav.open(key)}>
            <span className="tld-numeral">{twoDigits(i + 1)}</span>
            {x.icon && <Thumb src={guide.image(x.icon)} size={40} />}
            <span className="min-w-0 flex-1 text-[17px] font-semibold">{guide.text(x.name)}</span>
          </button>
        )
      })}
    </Page>
  )
}

function Foot({ gameId, kind, id, nav }: { gameId: string; kind: Kind; id: string; nav: GuidePageProps<Guide>['nav'] }) {
  return (
    <>
      <OnePageBack onBack={() => nav.back() || nav.page('survival')} />
      <EntryId id={id} />
      <StarButton gameId={gameId} entry={entry(kind, id)} />
    </>
  )
}

function Intro({ guide, icon, description }: { guide: Guide; icon?: string; description?: string }) {
  return (
    <div className="tld-box mt-1 flex items-center gap-4 p-4">
      {icon && <Thumb src={guide.image(icon)} size={88} />}
      <p className="min-w-0 text-[16px] leading-relaxed">{description ? guide.text(description) : t('No description.')}</p>
    </div>
  )
}

/** A list of text keys, or items (`GEAR_...`) that link to their entries. */
function Mixed({ guide, keys, on, nav }: { guide: Guide; keys: string[]; on: ReadonlySet<string>; nav: GuidePageProps<Guide>['nav'] }) {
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

function AfflictionPage({ guide, affliction: a, gameId, on, nav }: { guide: Guide; affliction: GuideAffliction; gameId: string; on: ReadonlySet<string>; nav: GuidePageProps<Guide>['nav'] }) {
  return (
    <Page title={guide.text(a.name)} foot={<Foot gameId={gameId} kind="affliction" id={a.id} nav={nav} />}>
      <Intro guide={guide} icon={a.icon} description={a.description} />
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
    </Page>
  )
}

function SkillPage({ guide, skill: s, gameId, nav }: { guide: Guide; skill: GuideSkill; gameId: string; nav: GuidePageProps<Guide>['nav'] }) {
  const levels = [...(s.levels ?? [])].sort((a, b) => a.level - b.level)
  return (
    <Page title={guide.text(s.name)} foot={<Foot gameId={gameId} kind="skill" id={s.id} nav={nav} />}>
      <Intro guide={guide} icon={s.icon} description={s.description} />
      {levels.length > 0 && <Heading>{t('Levels')}</Heading>}
      {levels.map((l) => (
        <div key={l.level} className="grid grid-cols-[3rem_1fr] gap-3 border-b border-[var(--j-rule)] py-2">
          <span className="tld-heading text-[22px] leading-none" title={t('Level {{level}}', { level: l.level })}>
            {roman(l.level)}
          </span>
          <ul className="grid gap-0.5 text-[16px]">
            {(l.benefits ?? []).map((b) => (
              <li key={b}>{guide.text(b)}</li>
            ))}
          </ul>
        </div>
      ))}
    </Page>
  )
}

function FeatPage({ guide, feat: f, gameId, nav }: { guide: Guide; feat: GuideFeat; gameId: string; nav: GuidePageProps<Guide>['nav'] }) {
  return (
    <Page title={guide.text(f.name)} foot={<Foot gameId={gameId} kind="feat" id={f.id} nav={nav} />}>
      <Intro guide={guide} icon={f.icon} description={f.description} />
      {f.requirement && (
        <>
          <Heading>{t('How to earn it')}</Heading>
          <p className="text-[16px]">{guide.text(f.requirement)}</p>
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
