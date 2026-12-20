// Settings for the map and what's on it while playing that are more than one switch.

import { Move } from 'lucide-react'
import { useRef, useState } from 'react'
import { errorText, t } from '../i18n'
import { backend } from '../lib/backend'
import { formatDistance } from '../lib/compass'
import { playerLooks } from '../lib/markerSet'
import { HUD_MARGIN } from '../lib/hudLayout'
import { anchoredRect, anchorOf, moveRect, type Rect } from '../lib/layout'
import { maxMinimapSize, MIN_MINIMAP_SIZE, minimapSize, scaledMinimap } from '../lib/minimap'
import { exportPins, importPins, newPinsFrom } from '../lib/pinTransfer'
import type { Corner } from '../lib/protocol'
import { screenSize } from '../lib/screen'
import { resetFog } from '../state/fog'
import { useStore } from '../state/store'
import { clearTrail } from '../state/trail'
import { Button, ConfirmButton, Segmented } from '../ui/controls'
import { trackDrag } from '../ui/dragRect'
import { cornerAnchor, creatureChoice, gameSettings, unexploredChoice, withCreatures, withUnexplored, type CreatureChoice, type MinimapShape, type UnexploredChoice } from './model'
import type { ControlProps } from './registry'
import { Row, SelectRow, SliderRow, SwitchRow } from './rows'
import { setMinimapLayout, useGameHud, useSettings } from './store'
import { pct } from './toggles'

/** Starts moving and resizing the map and mini-map (on the map, where you can see them). */
function EditLayoutButton() {
  return (
    <Button onClick={() => useStore.getState().setEditingLayout(true)}>
      <Move className="size-4" /> {t('Edit on screen')}
    </Button>
  )
}

export function MapLayout({ ctx: _ctx, ...text }: ControlProps) {
  return (
    <Row {...text}>
      <EditLayoutButton />
    </Row>
  )
}

/** Saved as how opaque the map is. */
export function MapOpacity({ ctx: _ctx, ...text }: ControlProps) {
  const opacity = useSettings((s) => s.ui.opacity)
  const setUi = useSettings((s) => s.setUi)
  return <SliderRow {...text} value={1 - opacity} min={0} max={0.6} step={0.02} format={pct} onChange={(v) => setUi({ opacity: 1 - v })} />
}

const UNEXPLORED: { id: UnexploredChoice; label: string }[] = [
  { id: 'show', label: 'Show them' },
  { id: 'shade', label: 'Shade them' },
  { id: 'shade-hide-pins', label: 'Shade them, hide their pins' },
  { id: 'cover', label: 'Cover them with clouds' },
  { id: 'cover-hide-pins', label: 'Cover them, hide their pins' },
]

export function Unexplored({ ctx: _ctx, ...text }: ControlProps) {
  const choice = useSettings((s) => unexploredChoice(s.ui))
  const radius = useSettings((s) => s.ui.fogRadius)
  const units = useSettings((s) => s.ui.units)
  const setUi = useSettings((s) => s.setUi)
  return (
    <>
      <SelectRow {...text} value={choice} options={UNEXPLORED} onChange={(v) => setUi(withUnexplored(v))} />
      {choice !== 'show' && (
        <SliderRow label={t('How far you see')} value={radius} min={25} max={300} step={25} format={(m) => formatDistance(m, units)} onChange={(fogRadius) => setUi({ fogRadius })} />
      )}
    </>
  )
}

/** Forgets the path walked so far, or the places seen in this world. */
export function StartOver({ ctx, ...text }: ControlProps) {
  // Said on the buttons: with the trail hidden, or from the launcher, nothing else shows it.
  const [done, setDone] = useState<'trail' | 'places' | null>(null)
  return (
    <Row {...text}>
      <Button
        disabled={done === 'trail'}
        onClick={() => {
          clearTrail()
          setDone('trail')
        }}
      >
        {done === 'trail' ? t('Cleared') : t('Clear trail')}
      </Button>
      {ctx.window === 'map' && (
        <ConfirmButton
          confirm={t('Forget all of them?')}
          disabled={done === 'places'}
          onConfirm={() => {
            void resetFog()
            setDone('places')
          }}
        >
          {done === 'places' ? t('Forgotten') : t('Forget places')}
        </ConfirmButton>
      )}
    </Row>
  )
}

const pinCount = (n: number) => (n === 1 ? t('1 pin') : t('{{count}} pins', { count: n }))

/** Saves this world's custom pins to a file, and adds pins from one. */
export function PinFiles({ ctx: _ctx, ...text }: ControlProps) {
  const fileRef = useRef<HTMLInputElement>(null)
  const { notify } = useStore.getState()
  const save = async () => {
    const { game, user } = useStore.getState()
    if (!game) return
    try {
      if (await backend.saveTextFile(`${game.id}-pins.json`, exportPins(game.id, user.customPins))) notify(t('Saved {{pins}}', { pins: pinCount(user.customPins.length) }))
    } catch (e) {
      notify(t('Could not save the pins: {{error}}', { error: String(e) }), 'error')
    }
  }
  const load = async (file: File) => {
    const { game, user, upsertCustomPin } = useStore.getState()
    if (!game) return
    try {
      const added = newPinsFrom(importPins(await file.text(), game.id), user.customPins, () => `custom-${crypto.randomUUID()}`)
      added.forEach(upsertCustomPin)
      notify(added.length ? t('Added {{pins}}', { pins: pinCount(added.length) }) : t('You already have those pins'))
    } catch (e) {
      notify(errorText(e), 'error')
    }
  }
  return (
    <Row {...text}>
      {/* Picking a file happens in a window of the system's, which a controller can't use. */}
      <div className="flex gap-1.5 controller:hidden">
        <Button onClick={() => void save()}>{t('Export')}</Button>
        <Button onClick={() => fileRef.current?.click()}>{t('Import')}</Button>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0]
          if (f) void load(f)
          e.target.value = ''
        }}
      />
    </Row>
  )
}

// While playing ---------------------------------------------------------------------

const CORNERS: { id: Corner; label: string }[] = [
  { id: 'top_left', label: 'Top left' },
  { id: 'top_right', label: 'Top right' },
  { id: 'bottom_left', label: 'Bottom left' },
  { id: 'bottom_right', label: 'Bottom right' },
]
/** This close to the middle or an edge, the mini-map goes to it. */
const SNAP = 0.06
const snapped = (v: number) => [0, 0.5, 1].find((to) => Math.abs(v - to) < SNAP) ?? v

/** The player's screen, small, with the mini-map on it: a click sends it to a corner, a drag anywhere. */
export function MinimapPlace({ ctx, ...text }: ControlProps) {
  const gameId = ctx.game?.id
  const hud = useGameHud(gameId)
  const picture = useRef<HTMLDivElement>(null)
  const [dragged, setDragged] = useState<Rect | null>(null)
  const screen = screenSize()
  const { width, height, anchor } = hud
  const rect = dragged ?? anchoredRect(anchor, minimapSize(hud, screen), screen, HUD_MARGIN)
  const place = (to: { x: number; y: number }) => setMinimapLayout(gameId, { anchor: to, width, height })
  const share = (part: number, of: number) => `${(part / of) * 100}%`
  return (
    <div className="space-y-2 py-1.5">
      <Row {...text}>{ctx.window === 'map' && <EditLayoutButton />}</Row>
      <div ref={picture} className="relative mx-auto grid max-w-md grid-cols-2 overflow-hidden rounded-field bg-well-strong inset-ring inset-ring-line-strong" style={{ aspectRatio: `${screen.width} / ${screen.height}` }}>
        {CORNERS.map((c) => {
          const to = cornerAnchor(c.id)
          return <button key={c.id} type="button" aria-label={t(c.label)} title={t(c.label)} aria-pressed={to.x === anchor.x && to.y === anchor.y} className="cursor-pointer rounded-control transition-colors hover:bg-raised" onClick={() => place(to)} />
        })}
        <span
          aria-hidden="true"
          className={`absolute cursor-move touch-none border-2 border-panel bg-ink ${hud.shape === 'round' ? 'rounded-full' : 'rounded-[5px]'}`}
          style={{ left: share(rect.left, screen.width), top: share(rect.top, screen.height), width: share(rect.width, screen.width), height: share(rect.height, screen.height), opacity: hud.opacity }}
          onPointerDown={(e) => {
            const scale = screen.width / (picture.current?.getBoundingClientRect().width ?? screen.width)
            let at = rect
            trackDrag(
              e,
              (dx, dy) => {
                at = moveRect(rect, dx * scale, dy * scale, screen)
                setDragged(at)
              },
              () => {
                setDragged(null)
                const { x, y } = anchorOf(at, screen, HUD_MARGIN)
                place({ x: snapped(x), y: snapped(y) })
              },
            )
          }}
        />
      </div>
    </div>
  )
}

export function MinimapSize({ ctx, ...text }: ControlProps) {
  const gameId = ctx.game?.id
  const hud = useGameHud(gameId)
  const screen = screenSize()
  const size = minimapSize(hud, screen)
  const { width: most } = maxMinimapSize(screen)
  return (
    <SliderRow
      {...text}
      value={size.width / most}
      min={MIN_MINIMAP_SIZE / most}
      max={1}
      step={0.01}
      format={pct}
      onChange={(v) => setMinimapLayout(gameId, { anchor: hud.anchor, ...scaledMinimap(size, v, screen) })}
    />
  )
}

const SHAPES: { id: MinimapShape; label: string }[] = [
  { id: 'round', label: 'Round' },
  { id: 'square', label: 'Rectangular' },
]

export function MinimapShapeChoice({ ctx: _ctx, ...text }: ControlProps) {
  const shape = useSettings((s) => s.ui.hud.shape)
  const setHud = useSettings((s) => s.setHud)
  return (
    <Row {...text}>
      <Segmented label={text.label} value={shape} options={SHAPES} onChange={(next) => setHud({ shape: next })} />
    </Row>
  )
}

/** Saved as how opaque it is. */
export function MinimapOpacity({ ctx: _ctx, ...text }: ControlProps) {
  const opacity = useSettings((s) => s.ui.hud.opacity)
  const setHud = useSettings((s) => s.setHud)
  return <SliderRow {...text} value={1 - opacity} min={0} max={0.7} step={0.02} format={pct} onChange={(v) => setHud({ opacity: 1 - v })} />
}

/** Pointing toward enemies, and from how far. */
export function DangerAlert({ ctx, ...text }: ControlProps) {
  const id = ctx.game?.id
  const { dangerAlert, dangerMeters } = useSettings((s) => gameSettings(s.ui, id))
  const units = useSettings((s) => s.ui.units)
  const setGameSettings = useSettings((s) => s.setGameSettings)
  if (!id) return null
  return (
    <>
      <SwitchRow {...text} checked={dangerAlert} onChange={(on) => setGameSettings(id, { dangerAlert: on })} />
      {dangerAlert && (
        <SliderRow label={t('From this distance')} value={dangerMeters} min={10} max={100} step={5} format={(m) => formatDistance(m, units)} onChange={(meters) => setGameSettings(id, { dangerMeters: meters })} />
      )}
    </>
  )
}

/** Which of the game's looks the player's marker has, where its map pack has several. */
/** The option for the marker set's own player marker. */
const OWN_LOOK = ''

export function PlayerMarker({ ctx, ...text }: ControlProps) {
  const id = ctx.game?.id
  const set = useStore((s) => (s.game?.id === id ? s.game?.markerSet : undefined))
  const picked = useSettings((s) => gameSettings(s.ui, id).playerMarker)
  const setGameSettings = useSettings((s) => s.setGameSettings)
  const looks = playerLooks(set)
  if (!id || looks.length < 2) return null
  const options = looks.map((look) => ({ id: look.id ?? OWN_LOOK, label: look.name ?? 'Standard' }))
  const value = looks.find((look) => look.id !== null && look.id === picked)?.id ?? options[0].id
  return <SelectRow {...text} value={value} options={options} onChange={(v) => setGameSettings(id, { playerMarker: v === OWN_LOOK ? null : v })} />
}

const CREATURES: { id: CreatureChoice; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'no-animals', label: 'No animals' },
  { id: 'none', label: 'Hidden' },
]

export function Creatures({ ctx, ...text }: ControlProps) {
  const id = ctx.game?.id
  const choice = useSettings((s) => creatureChoice(gameSettings(s.ui, id)))
  const setGameSettings = useSettings((s) => s.setGameSettings)
  if (!id) return null
  return (
    <Row {...text}>
      <Segmented label={text.label} value={choice} options={CREATURES} onChange={(v) => setGameSettings(id, withCreatures(v))} />
    </Row>
  )
}
