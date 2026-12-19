// The Long Dark's notes reader: the full text of the notes, letters and journal pages found
// around the world. The left page lists them, the right shows the one open as a letter, with
// where it lies on the map. A note's pin shows its text on its card.
// An add-on module: its default export and pages are data, not components.
// oxlint-disable react/only-export-components

import { MapPin, ScrollText } from 'lucide-react'
import { useMemo } from 'react'
import { t } from '../../i18n'
import type { Pin } from '../../lib/game'
import { useStore } from '../../state/store'
import type { AddonModule, GuideNav, GuidePageProps, PinSectionProps } from '../types'
import { entry, noteKind, parseEntry, pinOfNote, searchGuide } from './entries'
import type { Guide, GuideNote } from './guide'
import { Book, Empty, EntryId, Heading, OnePageBack, Page, StarButton, Thumb, twoDigits, guideData } from './Journal'
import { About } from './About'
import { starredPage } from './Starred'

const ITEM_ICON = 'game:item-'

/** The note a pin is of: by the item in its picture (`game:item-<name>`, the item `GEAR_<name>`). */
export function noteOfPin(guide: Guide, pin: Pin): GuideNote | undefined {
  if (!pin.icon?.startsWith(ITEM_ICON)) return undefined
  return guide.notesIn.get(`GEAR_${pin.icon.slice(ITEM_ICON.length)}`)
}

/** A note's opening words, across its lines ("Wes," alone says little): many notes share a
 * title, and this tells them apart. The list cuts it to its width. */
export function opening(text: string, max = 160): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, max)
}

function Notes({ game, data: guide, entry: open, nav }: GuidePageProps<Guide>) {
  const opened = parseEntry(open)
  const note = opened?.kind === 'note' ? guide.notes.get(opened.id) : undefined
  return (
    <Book
      show={note ? 'right' : 'left'}
      left={<NoteList guide={guide} open={note?.id ?? null} nav={nav} />}
      right={
        note ? (
          <NotePage key={note.id} gameId={game.id} guide={guide} note={note} nav={nav} />
        ) : (
          <Page title={t('Notes')}>
            <p className="mt-2 text-[17px] text-[var(--j-ink-dim)]">{t('Pick a note to read it.')}</p>
          </Page>
        )
      }
    />
  )
}

/** The headings notes are listed under, in this order: the game's own kinds of collectible. */
const TYPES = ['note', 'postcard', 'story']

function typeTitle(type: string): string {
  if (type === 'postcard') return t('Postcards')
  if (type === 'story') return t('Story items')
  return t('Notes')
}

function NoteList({ guide, open, nav }: { guide: Guide; open: string | null; nav: GuideNav }) {
  const groups = useMemo(() => {
    const notes = [...guide.notes.values()]
      .map((n) => ({ note: n, title: guide.text(n.title), line: opening(guide.text(n.text)) }))
      .sort((a, b) => a.title.localeCompare(b.title) || a.line.localeCompare(b.line))
    const typeOf = (n: GuideNote) => (n.type && TYPES.includes(n.type) ? n.type : 'note')
    return TYPES.map((type) => ({ type, notes: notes.filter((n) => typeOf(n.note) === type) })).filter((g) => g.notes.length > 0)
  }, [guide])
  let n = 0
  return (
    <Page title={t('Notes')}>
      {groups.length === 0 && <Empty>{t('The guide has no notes yet.')}</Empty>}
      {groups.map(({ type, notes }) => (
        <div key={type}>
          {groups.length > 1 && <Heading>{typeTitle(type)}</Heading>}
          {notes.map(({ note, title, line }) => (
            <button key={note.id} type="button" className="tld-row" aria-current={note.id === open} onClick={() => nav.open(entry('note', note.id))}>
              <span className="tld-numeral">{twoDigits(++n)}</span>
              <span className="min-w-0 flex-1">
                <span className="block text-[17px] font-semibold">{title}</span>
                {line && line !== title && <span className="block truncate text-[15px] text-[var(--j-ink-dim)] italic">{line}</span>}
              </span>
            </button>
          ))}
        </div>
      ))}
    </Page>
  )
}

function NotePage({ gameId, guide, note, nav }: { gameId: string; guide: Guide; note: GuideNote; nav: GuideNav }) {
  const match = useMemo(() => pinOfNote(guide, note), [guide, note])
  const gamePins = useStore((s) => s.gamePins)
  const count = useMemo(() => gamePins.filter(match).length, [gamePins, match])
  const title = guide.text(note.title)
  const image = guide.image(note.image)
  return (
    <Page
      title={title}
      foot={
        <>
          <OnePageBack onBack={() => nav.back() || nav.page('notes')} />
          <EntryId id={note.item ?? note.id} />
          <StarButton gameId={gameId} entry={entry('note', note.id)} />
        </>
      }
    >
      <p className="mb-2 text-[14px] font-semibold tracking-wide text-[var(--j-accent)] uppercase">{noteKind(note.type)}</p>
      {image && (
        <div className="float-right mb-2 ml-4">
          <Thumb src={image} size={96} />
        </div>
      )}
      <div className="tld-letter select-text">{guide.text(note.text)}</div>
      <div className="clear-both mt-5">
        <button type="button" className="tld-button" disabled={!count} onClick={() => nav.showOnMap(title, match)}>
          <MapPin className="size-4" aria-hidden="true" />
          {count ? t('Show where it is') : t('Not on the map')}
        </button>
      </div>
    </Page>
  )
}

/** A note's text, on its pin's card. */
function NoteSection({ pin, data: guide, nav }: PinSectionProps<Guide>) {
  const note = noteOfPin(guide, pin)
  if (!note) return null
  return (
    <section className="grid gap-1.5 rounded-field bg-well px-3 py-2.5">
      <div className="flex items-center gap-2 text-small font-semibold text-ink-dim">
        <ScrollText className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate">{guide.text(note.title)}</span>
      </div>
      <p className="max-h-48 overflow-y-auto whitespace-pre-wrap select-text">{guide.text(note.text)}</p>
      <button type="button" className="w-max cursor-pointer font-semibold underline-offset-2 hover:underline" onClick={() => nav.open(entry('note', note.id))}>
        {t('Open in the notes reader')}
      </button>
    </section>
  )
}

export const notesPage = { id: 'notes', title: 'Notes', icon: ScrollText, kinds: ['note'], Component: Notes }

const notes: AddonModule<Guide> = {
  data: guideData,
  About,
  pages: [notesPage, starredPage],
  PinSection: NoteSection,
  search: (guide, query, on) => searchGuide(guide, query, on).filter((h) => parseEntry(h.entry)?.kind === 'note'),
}

export default notes
