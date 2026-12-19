// The open journal The Long Dark's guide pages are drawn in, and what its pages share.
// oxlint-disable react/only-export-components

import { ArrowLeft, Package, Star } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { t } from '../../i18n'
import { useGameSetting } from '../../settings/store'
import { toggleFavorite } from '../state'
import type { DataContext, GuideNav } from '../types'
import { entry as entryKey, KINDS, type EntryKind } from './entries'
import { itemName, loadGuide, type Guide } from './guide'
import './journal.css'

/** The data every one of The Long Dark's guide add-ons has: the `guide` part. */
export const guideData = ({ gameId, language }: DataContext) => loadGuide(gameId, language)

/**
 * Two pages side by side, or one where there's no room: `show` says which, the left (a list)
 * or the right (what's open from it).
 */
export function Book({ left, right, show }: { left: ReactNode; right: ReactNode; show: 'left' | 'right' }) {
  return (
    <div className="tld-journal size-full">
      <div className="tld-book" data-show={show}>
        <section className="tld-page tld-page-left">{left}</section>
        <div className="tld-spine" aria-hidden="true" />
        <section className="tld-page tld-page-right">{right}</section>
      </div>
    </div>
  )
}

/** A page: its title, what's on it, and a line at its foot. */
export function Page({ title, children, foot, label }: { title: ReactNode; children: ReactNode; foot?: ReactNode; label?: string }) {
  return (
    <>
      <header className="tld-page-head">
        <h2 className="tld-title" aria-label={label}>
          {title}
        </h2>
      </header>
      <div className="tld-page-body">{children}</div>
      {foot && <footer className="tld-page-foot">{foot}</footer>}
    </>
  )
}

/** Back to the list, where only one page fits. */
export function OnePageBack({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="tld-button tld-one-page" onClick={onBack}>
      <ArrowLeft className="size-4" aria-hidden="true" /> {t('Back')}
    </button>
  )
}

/** A picture from the guide, or a stand-in while there's none. */
export function Thumb({ src, size = 52, alt = '' }: { src: string | null | undefined; size?: number; alt?: string }) {
  const [failed, setFailed] = useState<string | null>(null)
  return (
    <span className="tld-thumb" style={{ width: size, height: size }}>
      {src && failed !== src ? (
        <img src={src} alt={alt} loading="lazy" draggable={false} onError={() => setFailed(src)} />
      ) : (
        <Package className="size-[55%] opacity-35" aria-hidden="true" />
      )}
    </span>
  )
}

/** Stars an entry, for the guide's Favorites. */
export function StarButton({ gameId, entry }: { gameId: string; entry: string }) {
  const starred = useGameSetting(gameId, 'guideFavorites').includes(entry)
  return (
    <button type="button" className="tld-button ml-auto" aria-pressed={starred} title={starred ? t('Remove from favorites') : t('Add to favorites')} onClick={() => toggleFavorite(gameId, entry)}>
      <Star className="size-4" fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
      {starred ? t('Favorite') : t('Add to favorites')}
    </button>
  )
}

/** An entry's id as the game has it, in small type: what the console takes. */
export function EntryId({ id }: { id: string }) {
  return <span className="tld-mono min-w-0 truncate text-[13px] text-[var(--j-ink-dim)] select-text">{id}</span>
}

/** An entry named in another's text: a link where its add-on is on. */
export function EntryLink({ kind, id, children, on, nav }: { kind: EntryKind; id: string; children: ReactNode; on: ReadonlySet<string>; nav: GuideNav }) {
  if (!on.has(KINDS[kind].addon)) return <span>{children}</span>
  return (
    <button type="button" className="tld-link text-left" onClick={() => nav.open(entryKey(kind, id))}>
      {children}
    </button>
  )
}

/** An item named in another entry: its name, a link to its page where the guide has it. */
export function ItemLink({ guide, id, on, nav }: { guide: Guide; id: string; on: ReadonlySet<string>; nav: GuideNav }) {
  const target = guide.variantOf.get(id) ?? id
  if (!guide.items.has(target)) return <span>{itemName(guide, id)}</span>
  return (
    <EntryLink kind="item" id={target} on={on} nav={nav}>
      {itemName(guide, id)}
    </EntryLink>
  )
}

/** A heading inside a page. */
export function Heading({ children }: { children: ReactNode }) {
  return <h3 className="tld-heading mt-5 mb-1.5 text-[22px] first:mt-1">{children}</h3>
}

/** Roman numerals for the index, as a journal has them. */
export function roman(n: number): string {
  const numerals: [number, string][] = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']]
  let out = ''
  for (const [value, letters] of numerals) {
    while (n >= value) {
      out += letters
      n -= value
    }
  }
  return out
}

/** "07": a list's numbers. */
export const twoDigits = (n: number) => String(n).padStart(2, '0')

/** What's empty, said quietly. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-[var(--j-ink-dim)]">{children}</p>
}
