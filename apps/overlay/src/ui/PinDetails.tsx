import { pinDescription, pinName } from '../i18n/pins'
import { t } from '../i18n'
import { Check, Copy, LocateFixed, Navigation, Pencil, Radio, Send, Timer, Trash2, Users, Zap } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { findPin, flyToPin, teleportToPin } from '../lib/actions'
import { formatDistance, type Units } from '../lib/compass'
import { depthText } from '../lib/depth'
import { useControllerFocus } from '../lib/focusNav'
import { LAYER_LABELS, type Pin } from '../lib/game'
import { foundSet } from '../lib/lookup'
import { groundDistance, type Projection } from '../lib/projection'
import type { Vec3 } from '../lib/protocol'
import { readyPeers, sendPing, shareTeleport, shareTrack, targetOfPin, useGamePings, useSyncStore, useTeleportsTogether } from '../lib/sync/sync'
import { formatRemaining } from '../lib/timers'
import { useCanTeleport, useTeleportOffered } from '../lib/teleport'
import { linkedPortals } from '../lib/worldExtras'
import { useStore } from '../state/store'
import { Button, ButtonGrid, CloseButton, ConfirmButton, Toggle } from './controls'
import { PinPreview } from './PinPreview'
import { PlaceDetails } from './PlaceDetails'
import { CategoryIcon } from './Sidebar'
import { useGameSetting, useSettings } from '../settings/store'

/** Countdowns offered on a pin, in minutes. */
const TIMER_MINUTES = [5, 15, 30, 60]

/** How far away it is, on its own so the player moving doesn't redraw the card around it. */
function PinDistance({ position, projection, unitsPerMeter, units }: { position: Vec3; projection: Projection; unitsPerMeter: number; units: Units }) {
  const distance = useStore((s) => {
    const local = s.snapshot?.local
    return local ? formatDistance(groundDistance(projection, local.position, position) / unitsPerMeter, units) : null
  })
  return distance && <span className="tabular-nums"> · {t('{{distance}} away', { distance })}</span>
}

/** The player's own note and countdown on a pin (any pin, not just their own). */
function PinExtras({ pinId }: { pinId: string }) {
  const note = useStore((s) => s.user.notes[pinId] ?? '')
  const endsAt = useStore((s) => s.user.timers[pinId] ?? null)
  const { setPinTimer } = useStore.getState()
  const [draft, setDraft] = useState<string | null>(null)
  // Typed here and not saved yet. Only that is ever saved from here: another window may be
  // editing the note too, and this card closing mustn't put its older text back.
  const unsaved = useRef<string | null>(null)
  const [now, setNow] = useState(() => Date.now())

  const save = useCallback(() => {
    const typed = unsaved.current?.trim()
    unsaved.current = null
    const s = useStore.getState()
    if (typed !== undefined && typed !== (s.user.notes[pinId] ?? '')) s.setPinNote(pinId, typed)
  }, [pinId])

  useEffect(() => {
    if (draft === null) return
    const t = setTimeout(save, 400)
    return () => clearTimeout(t)
  }, [draft, save])

  useEffect(() => save, [save])

  // Changed elsewhere since it was typed here: show what it says now.
  useEffect(
    () =>
      useStore.subscribe((s, prev) => {
        const now = s.user.notes[pinId]
        if (now !== prev.user.notes[pinId] && unsaved.current === null) setDraft((d) => (d?.trim() === (now ?? '') ? d : null))
      }),
    [pinId],
  )

  useEffect(() => {
    if (endsAt === null) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [endsAt])
  return (
    <div className="mt-3 space-y-2">
      <textarea
        rows={2}
        value={draft ?? note}
        placeholder={t('Add a note…')}
        aria-label={t('Your note on this pin')}
        onChange={(e) => {
          unsaved.current = e.target.value
          setDraft(e.target.value)
        }}
        onBlur={save}
        onKeyDown={(e) => e.stopPropagation()}
        className="w-full resize-none rounded-lg border border-line bg-black/30 px-2.5 py-1.5 text-[12.5px] outline-none transition-colors placeholder:text-ink-faint focus:border-accent/60"
      />
      <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-faint">
        {endsAt !== null ? (
          <>
            <Timer className="size-3.5 text-accent" />
            <span className="tabular-nums text-ink">{formatRemaining(endsAt - now)}</span>
            <button type="button" className="cursor-pointer rounded-md px-1.5 py-0.5 touch:px-2.5 touch:py-2 hover:bg-panel-raised hover:text-ink" onClick={() => setPinTimer(pinId, null)}>
              {t('Stop')}
            </button>
          </>
        ) : (
          <>
            <Timer className="size-3.5" />
            {TIMER_MINUTES.map((m) => (
              <button
                key={m}
                type="button"
                className="cursor-pointer rounded-md px-1.5 py-0.5 touch:px-2.5 touch:py-2 tabular-nums hover:bg-panel-raised hover:text-ink"
                title={t('Remind me in {{minutes}} minutes', { minutes: m })}
                onClick={() => setPinTimer(pinId, Date.now() + m * 60_000)}
              >
                {t('{{minutes}}m', { minutes: m })}
              </button>
            ))}
          </>
        )}
      </div>
    </div>
  )
}

/** Where a portal leads, as far as the portals seen so far can tell. */
function PortalLink({ pin, others }: { pin: Pin; others: Pin[] }) {
  const { selectPin } = useStore.getState()
  const units = useSettings((s) => s.ui.units)
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  if (others.length === 0) return <p className="mt-3 text-[12.5px] text-ink-dim">{t('No other portal named this has been seen yet.')}</p>
  if (others.length > 1) return <p className="mt-3 text-[12.5px] text-ink-dim">{t('{{count}} other portals share this name, so it could link to any of them.', { count: others.length })}</p>
  const distance = game && map ? Math.hypot(pin.position[map.projection.east] - others[0].position[map.projection.east], pin.position[map.projection.north] - others[0].position[map.projection.north]) / game.unitsPerMeter : null
  return (
    <button
      type="button"
      className="mt-3 cursor-pointer text-left text-[12.5px] text-accent hover:underline"
      onClick={() => {
        selectPin(others[0].id)
        flyToPin(others[0])
      }}
    >
      {distance !== null ? t('Linked to the portal {{distance}} away', { distance: formatDistance(distance, units) }) : t('Linked to the portal with this name')}
    </button>
  )
}

/** The preference applies to the next resource too. It never promises a locked survey is active. */
function SurveyPreference({ gameId }: { gameId: string }) {
  const supported = useStore((s) => s.status?.state === 'connected' && s.status.game_id === gameId && s.status.capabilities?.resource_survey)
  const enabled = useGameSetting(gameId, 'gameMap')
  const checked = useGameSetting(gameId, 'surveyTracked')
  if (!supported || !enabled) return null
  return (
    <div className="mt-2">
      <Toggle
        label={t('Track resources in PEEP.R')}
        hint={t('Uses one free survey slot while you track a resource. Your own selections stay in place.')}
        checked={checked}
        onChange={(surveyTracked) => useSettings.getState().setGameSettings(gameId, { surveyTracked })}
      />
    </div>
  )
}

export function PinDetails({ onEdit }: { onEdit: (pin: Pin) => void }) {
  const id = useStore((s) => s.selectedPinId)
  const game = useStore((s) => s.game)
  const map = useStore((s) => s.map)
  // Re-render when custom pins change (edits/deletes), not on unrelated filter toggles.
  useStore((s) => s.user.customPins)
  const found = useStore((s) => (id ? foundSet(s.user.found).has(id) : false))
  const tracked = useStore((s) => s.tracked)
  const units = useSettings((s) => s.ui.units)
  const live = useStore((s) => s.snapshot?.local != null)
  const gamePins = useStore((s) => s.gamePins)
  const teleportOffered = useTeleportOffered()
  const canTeleport = useCanTeleport()
  const teleportsTogether = useTeleportsTogether()
  const gamePings = useGamePings()
  const together = useSyncStore((s) => readyPeers(s).length > 0)
  const { selectPin, toggleFound, setTracked, deleteCustomPin, notify } = useStore.getState()
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(copiedTimer.current), [])
  const card = useRef<HTMLDivElement>(null)
  useControllerFocus(card, id)

  const pin = id ? findPin(id) : undefined
  const category = pin && game ? game.categories.find((c) => c.id === pin.category) : undefined
  const portals = useMemo(() => (pin && category?.linksByName ? linkedPortals(pin, gamePins) : null), [pin, category?.linksByName, gamePins])

  if (!pin || !game || !map) return null
  const copied = copiedId === pin.id
  const isTracked = tracked?.kind === 'pin' && tracked.id === pin.id
  // A pin dropped on the map has no height of its own.
  const depth = pin.snapToGround ? null : depthText(game, map.projection, pin.position, units)
  const coordsText = `${pin.position.x.toFixed(1)}, ${pin.snapToGround ? '—' : pin.position.y.toFixed(1)}, ${pin.position.z.toFixed(1)}`

  const copyCoords = () => {
    void navigator.clipboard.writeText(`${pin.position.x.toFixed(1)}, ${pin.position.z.toFixed(1)}`)
    notify(t('Coordinates copied'))
    setCopiedId(pin.id)
    clearTimeout(copiedTimer.current)
    copiedTimer.current = setTimeout(() => setCopiedId(null), 1500)
  }

  return (
    <div ref={card} data-area="card" className="glass surface-in scroll-thin pointer-events-auto min-h-0 w-[340px] max-w-full overflow-y-auto rounded-2xl p-4">
      <div className="flex items-start gap-3">
        <CategoryIcon gameId={game.id} category={category} icon={pin.icon} color={pin.color} size={36} />
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-[16px] font-semibold leading-tight">{pinName(pin)}</h2>
          <p className="text-[12px] text-ink-faint">
            {t(category?.name ?? pin.category)}
            {pin.layer && pin.layer !== 'surface' ? ` · ${t(LAYER_LABELS[pin.layer])}` : ''}
            {depth ? ` · ${depth}` : ''}
            <PinDistance position={pin.position} projection={map.projection} unitsPerMeter={game.unitsPerMeter} units={units} />
          </p>
        </div>
        <div className="-mr-1 -mt-1 flex items-center gap-0.5">
          <button
            type="button"
            className="grid size-7 touch:size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-faint transition-colors hover:bg-panel-raised hover:text-ink"
            onClick={() => flyToPin(pin)}
            aria-label={t('Locate on map')}
            title={t('Locate on map')}
          >
            <LocateFixed className="size-3.5" />
          </button>
          <CloseButton onClick={() => selectPin(null)} />
        </div>
      </div>
      <PinPreview gameId={game.id} pin={pin} />
      {(pin.description || pin.sharedBy) && <p className="mt-3 whitespace-pre-wrap text-[13px] leading-relaxed text-ink-dim">{pinDescription(pin)}</p>}
      {portals && <PortalLink pin={pin} others={portals} />}
      {category?.placeInfo && live && <PlaceDetails key={`place:${pin.id}`} position={pin.position} />}
      <PinExtras key={pin.id} pinId={pin.id} />
      {pin.resourceRow && <SurveyPreference gameId={game.id} />}
      <ButtonGrid data-first className="mt-4">
        <Button tone={isTracked ? 'primary' : 'default'} onClick={() => setTracked(isTracked ? null : { kind: 'pin', id: pin.id })}>
          <Navigation className="size-4" /> {isTracked ? t('Tracking') : t('Track')}
        </Button>
        {teleportOffered && (
          <Button disabled={!canTeleport} title={canTeleport ? undefined : t('Load your character in this world to teleport')} onClick={() => teleportToPin(pin)}>
            <Zap className="size-4" /> {t('Teleport')}
          </Button>
        )}
        {teleportOffered && teleportsTogether && (
          <Button
            disabled={!canTeleport}
            title={t('Teleports you, and everyone connected once they accept')}
            onClick={() => {
              const target = targetOfPin(pin.id)
              if (target) shareTeleport(target)
              void teleportToPin(pin)
            }}
          >
            <Users className="size-4" /> {t('Teleport everyone')}
          </Button>
        )}
        {gamePings && (
          <Button
            title={game.id === 'grounded-2' ? t('Move your shared in-game waypoint here') : t('Ping this location for players in the game')}
            onClick={() => sendPing(pin.position, pin.layer ?? 'surface')}
          >
            <Radio className="size-4 shrink-0" /> {t('Ping in game')}
          </Button>
        )}
        {together && (
          <Button
            title={t('Ask the other players to track this too')}
            onClick={() => {
              const target = targetOfPin(pin.id)
              if (target) shareTrack(target)
            }}
          >
            <Send className="size-4" /> {t('Share')}
          </Button>
        )}
        <Button tone={found ? 'primary' : 'default'} onClick={() => toggleFound(pin.id)}>
          <Check className="size-4" /> {found ? t('Found') : t('Mark found')}
        </Button>
        {pin.custom && (
          <>
            <Button onClick={() => onEdit(pin)}>
              <Pencil className="size-4" /> {t('Edit')}
            </Button>
            <ConfirmButton key={pin.id} confirm={t('Delete for good?')} onConfirm={() => deleteCustomPin(pin.id)}>
              <Trash2 className="size-4" /> {t('Delete')}
            </ConfirmButton>
          </>
        )}
      </ButtonGrid>
      <button
        type="button"
        onClick={copyCoords}
        title={t('Copy coordinates')}
        className="mt-3 flex cursor-pointer items-center gap-1.5 rounded-md px-1 py-0.5 touch:py-2 font-mono text-[11px] text-ink-faint transition-colors hover:bg-panel-raised hover:text-ink"
      >
        {copied ? <Check className="size-3 text-live" /> : <Copy className="size-3" />}
        <span>{coordsText}</span>
      </button>
    </div>
  )
}
