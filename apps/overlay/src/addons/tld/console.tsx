// The Long Dark's console: things done in the game the way its own developer console does
// them, through the agent (no mod). A page of the guide panel on the old terminal of the
// favorites page. Each action is a request to the agent, run on the game's main thread; the
// agent refuses it at a menu, while loading and when the player is dead. Nothing runs while
// the page is closed, and nothing is asked again on its own while it's open.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { RotateCcw, Terminal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { errorText, t } from '../../i18n'
import type { ConsoleAction, ConsoleStat, ConsoleStatus } from '../../lib/protocol'
import { gameSettings } from '../../settings/model'
import { useGameSetting, useSettings } from '../../settings/store'
import type { AddonModule, GuidePage, GuidePageProps } from '../types'
import { About } from './About'
import {
  afflictionIcon,
  afflictionName,
  animalName,
  describeAction,
  hourText,
  isRecentAction,
  MAX_ITEMS,
  skillIcon,
  skillName,
  statName,
  weatherName,
  withRecentAction,
} from './consoleActions'
import { itemName, type Guide, type GuideItem } from './guide'
import { guideData } from './Journal'
import './journal.css'

/** The backend command (`src-tauri/src/console.rs`), for the overlay and map windows only. */
const RUN = 'plugin:console|run'

const TABS = ['items', 'skills', 'bars', 'cures', 'world', 'wildlife', 'map', 'recent'] as const
type Tab = (typeof TABS)[number]

function tabName(tab: Tab): string {
  switch (tab) {
    case 'items':
      return t('Items')
    case 'skills':
      return t('Skills')
    case 'bars':
      return t('Status')
    case 'cures':
      return t('Cures')
    case 'world':
      return t('World')
    case 'wildlife':
      return t('Wildlife')
    case 'map':
      return t('Map')
    case 'recent':
      return t('Recent')
  }
}

/** A line of the terminal's output. */
interface Line {
  id: number
  text: string
  error?: boolean
}

/** How many output lines are kept. */
const LINES = 4

function ConsolePage({ game, data: guide, backend }: GuidePageProps<Guide>) {
  const saved = useGameSetting(game.id, 'consoleRecent')
  const recent = useMemo(() => saved.filter(isRecentAction), [saved])
  const [latest, setLatest] = useState<ConsoleStatus | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<Tab>('items')
  const [lines, setLines] = useState<Line[]>([])
  const next = useRef(0)

  const say = useCallback((text: string, error?: boolean) => {
    setLines((all) => [...all, { id: next.current++, text, error }].slice(-LINES))
  }, [])

  const run = useCallback(
    async (action: ConsoleAction) => {
      setBusy(true)
      const shown = action.action !== 'status'
      if (shown) say(`> ${describeAction(guide, action)}`)
      try {
        const result = await backend.call<ConsoleStatus>(RUN, { action })
        setLatest(result)
        setRefused(null)
        if (shown) {
          say(t('Done.'))
          const { ui, setGameSettings } = useSettings.getState()
          const current = gameSettings(ui, game.id).consoleRecent.filter(isRecentAction)
          setGameSettings(game.id, { consoleRecent: withRecentAction(current, action) })
        }
      } catch (e) {
        if (shown) say(errorText(e), true)
        else setRefused(errorText(e))
      } finally {
        setBusy(false)
      }
    },
    [backend, game.id, guide, say],
  )

  // What the game offers and how the player is: once the page opens and when the game comes.
  useEffect(() => {
    if (!backend.connected) return
    let live = true
    backend.call<ConsoleStatus>(RUN, { action: { action: 'status' } }).then(
      (result) => {
        if (!live) return
        setLatest(result)
        setRefused(null)
      },
      (e: unknown) => {
        if (live) setRefused(errorText(e))
      },
    )
    return () => {
      live = false
    }
  }, [backend])

  const status = backend.connected ? latest : null
  const offers = status?.offers
  const inGame = (status?.stats.length ?? 0) > 0
  const body = (() => {
    if (!backend.connected) return <Note>{t('Start The Long Dark with Game Maps running to use the console.')}</Note>
    if (!offers) return <Note>{refused ?? t('Asking the game…')}</Note>
    if (tab === 'recent') return <RecentList guide={guide} recent={recent} busy={busy} inGame={inGame} run={run} />
    if (!inGame) return <Note>{t('Load a game. The console works while you play, not at a menu, while loading or after dying.')}</Note>
    switch (tab) {
      case 'items':
        return offers.items ? <Items guide={guide} busy={busy} run={run} /> : <Missing />
      case 'skills':
        return <Skills guide={guide} status={status} busy={busy} run={run} />
      case 'bars':
        return <Bars status={status} busy={busy} run={run} />
      case 'cures':
        return <Cures guide={guide} cures={offers.cures} all={offers.cure_all} busy={busy} run={run} />
      case 'world':
        return <World weathers={offers.weathers} time={offers.time} busy={busy} run={run} />
      case 'wildlife':
        return <Wildlife animals={offers.animals} busy={busy} run={run} />
      case 'map':
        return offers.reveal_map ? <RevealMap busy={busy} run={run} /> : <Missing />
    }
  })()

  return (
    <div className="tld-journal grid size-full place-items-center p-2">
      <div className="tld-terminal h-full">
        <div className="tld-screen">
          <div className="tld-screen-body tld-console">
            <div className="flex items-center gap-[2cqw] border-b border-current/30 pb-[1cqh]">
              <Terminal className="size-[max(14px,4.5cqh)] shrink-0" aria-hidden="true" />
              <h2 className="tld-console-title">{t('Console')}</h2>
              <button
                type="button"
                className="tld-key ml-auto"
                disabled={!backend.connected || busy}
                title={t('Read the game again')}
                aria-label={t('Read the game again')}
                onClick={() => void run({ action: 'status' })}
              >
                <RotateCcw className="size-[max(12px,3.6cqh)]" aria-hidden="true" />
              </button>
            </div>
            <div className="tld-console-tabs" role="tablist" aria-label={t('Console')}>
              {TABS.map((id) => (
                <button key={id} type="button" role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                  {tabName(id)}
                </button>
              ))}
            </div>
            <div className="tld-console-body" role="tabpanel" aria-busy={busy}>
              {body}
            </div>
            <div className="tld-console-out" aria-live="polite">
              {lines.map((line) => (
                <p key={line.id} className={line.error ? 'tld-console-error' : undefined}>
                  {line.error ? `! ${line.text}` : line.text}
                </p>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

type Run = (action: ConsoleAction) => Promise<void>

function Note({ children }: { children: ReactNode }) {
  return <p className="py-[3cqh] opacity-75">{children}</p>
}

function Missing() {
  return <Note>{t("This version of the game doesn't have it.")}</Note>
}

/** A row of the list, as on the favorites screen. */
function Row({ image, mono, children, onClick, disabled, selected }: { image?: string | null; mono?: boolean; children: ReactNode; onClick: () => void; disabled?: boolean; selected?: boolean }) {
  return (
    <button type="button" className="tld-screen-row" aria-pressed={selected} disabled={disabled} onClick={onClick}>
      {image !== undefined && (image ? <img src={image} alt="" loading="lazy" draggable={false} className={mono ? 'tld-screen-mono' : undefined} /> : <span className="w-[max(22px,8cqh)] shrink-0" />)}
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </button>
  )
}

function Heading({ children }: { children: ReactNode }) {
  return <h3 className="tld-console-heading">{children}</h3>
}

function Items({ guide, busy, run }: { guide: Guide; busy: boolean; run: Run }) {
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<GuideItem | null>(null)
  const [count, setCount] = useState(1)
  const [condition, setCondition] = useState('')
  const all = useMemo(() => [...guide.items.values()].sort((a, b) => guide.text(a.name).localeCompare(guide.text(b.name))), [guide])
  const found = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return all.slice(0, 40)
    return all.filter((i) => guide.text(i.name).toLowerCase().includes(q) || guide.english(i.name).toLowerCase().includes(q) || i.id.toLowerCase().includes(q)).slice(0, 40)
  }, [all, guide, query])
  const percent = condition.trim() === '' ? null : Math.max(1, Math.min(100, Math.round(Number(condition))))
  const valid = picked && Number.isInteger(count) && count >= 1 && count <= MAX_ITEMS && (percent === null || Number.isFinite(percent))
  return (
    <div className="grid gap-[1.5cqh]">
      <input
        type="search"
        className="tld-console-input w-full"
        placeholder={t('Search items')}
        aria-label={t('Search items')}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="max-h-[32cqh] overflow-y-auto [scrollbar-width:thin]">
        {found.length === 0 && <Note>{t('No item by that name.')}</Note>}
        {found.map((item) => (
          <Row key={item.id} image={guide.image(item.image)} selected={picked?.id === item.id} onClick={() => setPicked(item)}>
            {guide.text(item.name)} <span className="opacity-60">{item.id}</span>
          </Row>
        ))}
      </div>
      {/* What's picked on a line of its own, and how to add it under it, apart from the list. */}
      <div className="grid gap-[1.2cqh] border-t border-dashed border-current/40 pt-[1.5cqh]">
        <p className={picked ? 'truncate' : 'truncate opacity-60'}>{picked ? itemName(guide, picked.id) : t('Pick an item.')}</p>
        <div className="flex flex-wrap items-center gap-x-[5cqw] gap-y-[1.2cqh]">
          <label className="flex items-center gap-[1.5cqw]">
            {t('How many')}
            <input type="number" className="tld-console-input w-[7ch]" min={1} max={MAX_ITEMS} value={count} onChange={(e) => setCount(Math.round(Number(e.target.value)))} />
          </label>
          <label className="flex items-center gap-[1.5cqw]" title={t("Leave it empty for the game's own")}>
            {t('Condition %')}
            <input type="number" className="tld-console-input w-[6ch]" min={1} max={100} placeholder="—" value={condition} onChange={(e) => setCondition(e.target.value)} />
          </label>
          <button type="button" className="tld-key ml-auto" disabled={!valid || busy} onClick={() => picked && void run({ action: 'add_item', item: picked.id, count, condition: percent })}>
            {t('Add')}
          </button>
        </div>
      </div>
    </div>
  )
}

function Skills({ guide, status, busy, run }: { guide: Guide; status: ConsoleStatus; busy: boolean; run: Run }) {
  const levels = new Map(status.skills.map((s) => [s.skill, s]))
  return (
    <div>
      {status.offers.skills.map((id) => {
        const skill = levels.get(id)
        const max = skill?.max ?? 5
        const icon = skillIcon(guide, id)
        return (
          <div key={id} className="tld-console-line">
            {icon ? <img src={icon} alt="" className="tld-console-icon tld-screen-mono" /> : <span className="tld-console-icon" />}
            <span className="min-w-0 flex-1 truncate">{skillName(guide, id)}</span>
            <span className="flex gap-1" role="group" aria-label={t('Level of {{skill}}', { skill: skillName(guide, id) })}>
              {Array.from({ length: max }, (_, i) => i + 1).map((level) => (
                <button key={level} type="button" className="tld-key tabular-nums" aria-pressed={skill?.level === level} disabled={busy} onClick={() => void run({ action: 'set_skill', skill: id, level })}>
                  {level}
                </button>
              ))}
            </span>
          </div>
        )
      })}
    </div>
  )
}

function Bars({ status, busy, run }: { status: ConsoleStatus; busy: boolean; run: Run }) {
  const now = new Map(status.stats.map((s) => [s.stat, s.percent]))
  return (
    <div>
      <p className="pb-[1cqh] opacity-75">{t('A full bar is the best: fed, not thirsty, rested and warm.')}</p>
      {status.offers.stats.map((stat) => (
        <Bar key={`${stat}:${Math.round(now.get(stat) ?? 0)}`} stat={stat} value={now.get(stat) ?? 0} busy={busy} run={run} />
      ))}
    </div>
  )
}

function Bar({ stat, value, busy, run }: { stat: ConsoleStat; value: number; busy: boolean; run: Run }) {
  const [wanted, setWanted] = useState(Math.round(value))
  return (
    <div className="tld-console-line">
      <span className="w-[11ch] shrink-0 truncate">{statName(stat)}</span>
      <span className="w-[5ch] shrink-0 text-right tabular-nums">{Math.round(value)}%</span>
      <input type="range" className="tld-console-range min-w-0 flex-1" min={0} max={100} value={wanted} aria-label={statName(stat)} onChange={(e) => setWanted(Number(e.target.value))} />
      <button type="button" className="tld-key tabular-nums" disabled={busy} onClick={() => void run({ action: 'set_stat', stat, percent: wanted })}>
        {t('Set {{percent}}%', { percent: wanted })}
      </button>
      <button type="button" className="tld-key" disabled={busy} onClick={() => void run({ action: 'set_stat', stat, percent: 100 })}>
        {t('Fill')}
      </button>
    </div>
  )
}

function Cures({ guide, cures, all, busy, run }: { guide: Guide; cures: string[]; all: boolean; busy: boolean; run: Run }) {
  const sorted = useMemo(() => [...cures].sort((a, b) => afflictionName(guide, a).localeCompare(afflictionName(guide, b))), [cures, guide])
  return (
    <div>
      {all && (
        <button type="button" className="tld-key mb-[1.5cqh]" disabled={busy} onClick={() => void run({ action: 'cure', affliction: null })}>
          {t('Cure every affliction')}
        </button>
      )}
      {sorted.map((id) => (
        <Row key={id} image={afflictionIcon(guide, id)} mono disabled={busy} onClick={() => void run({ action: 'cure', affliction: id })}>
          {afflictionName(guide, id)}
        </Row>
      ))}
    </div>
  )
}

function World({ weathers, time, busy, run }: { weathers: string[]; time: boolean; busy: boolean; run: Run }) {
  const [hour, setHour] = useState(12)
  return (
    <div>
      {time && (
        <>
          <Heading>{t('Time of day')}</Heading>
          <div className="tld-console-line">
            <input type="range" className="tld-console-range min-w-0 flex-1" min={0} max={23} value={hour} aria-label={t('Time of day')} onChange={(e) => setHour(Number(e.target.value))} />
            <span className="w-[6ch] shrink-0 text-right tabular-nums">{hourText(hour)}</span>
            <button type="button" className="tld-key" disabled={busy} onClick={() => void run({ action: 'set_time', hour })}>
              {t('Set')}
            </button>
          </div>
        </>
      )}
      {weathers.length > 0 && (
        <>
          <Heading>{t('Weather')}</Heading>
          <p className="pb-[1cqh] opacity-75">{t('The sky changes over a little while, as it does in the game.')}</p>
          <div className="flex flex-wrap gap-[1.5cqw]">
            {weathers.map((w) => (
              <button key={w} type="button" className="tld-key" disabled={busy} onClick={() => void run({ action: 'set_weather', weather: w })}>
                {weatherName(w)}
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function Wildlife({ animals, busy, run }: { animals: string[]; busy: boolean; run: Run }) {
  return (
    <div>
      <p className="pb-[1cqh] opacity-75">{t('It comes a little way from you, wherever you are. Predators can attack.')}</p>
      <div className="flex flex-wrap gap-[1.5cqw]">
        {animals.map((a) => (
          <button key={a} type="button" className="tld-key" disabled={busy} onClick={() => void run({ action: 'spawn', animal: a })}>
            {animalName(a)}
          </button>
        ))}
      </div>
    </div>
  )
}

function RevealMap({ busy, run }: { busy: boolean; run: Run }) {
  return (
    <div>
      <p className="pb-[1.5cqh] opacity-75">{t("Draws the whole region you're in on the game's map, as if you had surveyed it all.")}</p>
      <button type="button" className="tld-key" disabled={busy} onClick={() => void run({ action: 'reveal_map' })}>
        {t("Reveal the region's map")}
      </button>
    </div>
  )
}

function RecentList({ guide, recent, busy, inGame, run }: { guide: Guide; recent: ConsoleAction[]; busy: boolean; inGame: boolean; run: Run }) {
  if (recent.length === 0) return <Note>{t('What you run shows here, to run again.')}</Note>
  return (
    <div>
      {recent.map((action) => (
        <Row key={JSON.stringify(action)} disabled={busy || !inGame} onClick={() => void run(action)}>
          {describeAction(guide, action)}
        </Row>
      ))}
    </div>
  )
}

export const consolePage: GuidePage<Guide> = { id: 'console', title: 'Console', icon: Terminal, Component: ConsolePage }

const consoleAddon: AddonModule<Guide> = {
  data: guideData,
  About,
  pages: [consolePage],
}

export default consoleAddon
