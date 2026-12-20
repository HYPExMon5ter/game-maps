// People as round faces: their game character or their letters, with what's going on around
// and on them. Sizes follow from one number, so a face reads at 24 px and at 64.

import { Check, Heart, Minus, Users, X } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { iconStyle, iconUrl } from '../../lib/game'
import { isMarkerArt } from '../../lib/markerSet'
import { luminance } from '../../lib/theme/colors'
import { isOpen, type Move } from '../../lib/party/party'
import { lettersOf, YOU, type Person } from '../../lib/party/people'
import { gameSettings } from '../../settings/model'
import { useSettings } from '../../settings/store'
import { selectPlayerMarker, selectPortrait, useStore } from '../../state/store'

/** Smaller than this, there's only room for one letter and no marks. */
const SMALL = 30

const LETTERS_DARK = '#0c1411'

/** Dark or white letters on a player's colour, which games give as `rgb(r,g,b)`. */
function lettersColor(color: string): string {
  const rgb = /^rgb\((\d+),(\d+),(\d+)\)$/.exec(color)
  const hex = rgb ? `#${rgb.slice(1).map((v) => Number(v).toString(16).padStart(2, '0')).join('')}` : color
  return (luminance(hex) ?? 1) > 0.19 ? LETTERS_DARK : '#ffffff'
}

/** The disc every face is on, with the rim that keeps it apart from any map or game. */
function Disc({ size, background, className = '', children }: { size: number; background: string; className?: string; children: ReactNode }) {
  const style: CSSProperties = { width: size, height: size, background, borderWidth: Math.max(1.5, size * 0.062) }
  return (
    <span className={`relative block shrink-0 rounded-full border-white shadow-[0_0_0_1.5px_var(--color-edge)] ${className}`} style={style} aria-hidden="true">
      {children}
    </span>
  )
}

/**
 * `onMap`: where the face stands for them on a map, where a player without a portrait has the
 * game's own marker in it rather than their letters (their name is beside it).
 */
export function Face({ person, size = 44, move, there, gone, onMap }: { person: Person; size?: number; move?: Move; there?: boolean; gone?: boolean; onMap?: boolean }) {
  const gameId = useStore((s) => s.game?.id)
  const picked = useSettings((s) => gameSettings(s.ui, gameId).playerMarker)
  const portrait = useStore((s) => selectPortrait(person.character)(s) ?? (onMap && person.kind === 'player' ? selectPlayerMarker(person.id === YOU, picked)(s) : undefined))
  const turns = useStore((s) => !!portrait && !!s.game?.markerSet?.pointing.includes(portrait))
  const url = gameId && portrait ? iconUrl(gameId, portrait) : null
  const small = size < SMALL
  const style = portrait ? iconStyle(portrait) : null
  const contained = style === 'tinted' || (!!portrait && isMarkerArt(portrait))
  // A white marker goes dark on a light colour, as letters do.
  const dark = style === 'marker' && lettersColor(person.color) === LETTERS_DARK
  return (
    <Disc size={size} background={gone ? `color-mix(in srgb, ${person.color} 22%, #a3afa8)` : person.color}>
      {url ? (
        <img
          src={url}
          alt=""
          draggable={false}
          className={`absolute ${contained ? 'inset-[12%] size-[76%] object-contain drop-shadow-[0_0_1px_rgb(0_0_0/0.55)]' : 'inset-0 size-full rounded-full object-cover'} ${dark ? 'brightness-[0.1]' : ''} ${turns ? 'map-face-turns' : ''} ${gone ? 'brightness-75 grayscale' : ''}`}
        />
      ) : (
        <b className="absolute inset-0 grid place-items-center leading-none font-bold" style={{ fontSize: Math.max(12, size * 0.4), color: gone ? LETTERS_DARK : lettersColor(person.color) }}>
          {lettersOf(person.name, small)}
        </b>
      )}
      {!small && person.kind === 'companion' && person.nth !== null && (
        <i className="absolute -top-1 -left-1 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-[#16231d] px-1 text-small leading-none font-bold text-white not-italic ring-[1.5px] ring-white">{person.nth}</i>
      )}
      <Ring move={move} />
      {!small && <StateMark move={move} there={there} />}
      {!small && person.needsHelp && (
        <span className="absolute -top-1 -right-1 grid size-5 place-items-center rounded-full bg-[#d8331c] text-white ring-2 ring-panel">
          <Heart className="size-3" strokeWidth={3} />
        </span>
      )}
    </Disc>
  )
}

const RING = 2 * Math.PI * 46

/** Dots around a face while its player is asked, a closed ring once they're on the way. */
function Ring({ move }: { move?: Move }) {
  if (!isOpen(move)) return null
  return (
    <svg className="absolute -inset-[15%] size-[130%] overflow-visible" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="46" fill="none" stroke="var(--color-ink)" strokeWidth="6" strokeLinecap="round" strokeDasharray={move!.state === 'asked' ? `0.1 ${RING / 18 - 0.1}` : undefined} />
    </svg>
  )
}

function StateMark({ move, there }: { move?: Move; there?: boolean }) {
  const bad = move?.state === 'declined' || move?.state === 'failed' || move?.state === 'missed'
  if (!bad && !there) return null
  const Icon = !bad ? Check : move.state === 'missed' ? Minus : X
  return (
    <span className={`absolute -right-1 -bottom-1 grid size-5 place-items-center rounded-full ring-2 ring-panel ${bad ? 'bg-danger text-panel' : 'bg-accent text-accent-ink'}`}>
      <Icon className="size-3.5" strokeWidth={3} />
    </span>
  )
}

/** The colours of several people as a pie. */
function pie(people: Person[]): string {
  const colors = [...new Set(people.map((p) => p.color))].slice(0, 8)
  if (colors.length < 2) return colors[0] ?? '#55645c'
  return `conic-gradient(${colors.map((c, i) => `${c} ${(i / colors.length) * 100}% ${((i + 1) / colors.length) * 100}%`).join(', ')})`
}

/** Several people as one face: their colours around how many they are, or a sign for "everyone" while that's few (but for `number`). */
export function ManyFaces({ people, count = people.length, size = 44, number = count > 5 }: { people: Person[]; count?: number; size?: number; number?: boolean }) {
  return (
    <Disc size={size} background={pie(people)}>
      {number ? (
        <b className="absolute inset-[12%] grid place-items-center rounded-full bg-[#16231d] leading-none font-bold tabular-nums text-white" style={{ fontSize: Math.max(12, size * 0.36) }}>
          {count}
        </b>
      ) : (
        <Users className="absolute inset-0 m-auto size-[58%] text-white drop-shadow-[0_1px_1px_rgb(0_0_0/0.6)]" strokeWidth={2.4} />
      )}
    </Disc>
  )
}

/** A few faces overlapping, for people there's a list of behind a button. */
export function FaceStack({ people, size = 28, max = 3 }: { people: Person[]; size?: number; max?: number }) {
  return (
    <span className="flex items-center">
      {people.slice(0, max).map((p, i) => (
        <span key={p.id} style={{ marginLeft: i ? -size * 0.38 : 0 }}>
          <Face person={p} size={size} />
        </span>
      ))}
    </span>
  )
}
