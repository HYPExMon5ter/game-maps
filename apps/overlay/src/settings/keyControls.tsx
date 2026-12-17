// Settings that are keys. The backend keeps them: it's what listens for them in the game.

import type { ComponentType } from 'react'
import { t } from '../i18n'
import { backend, type ActionKeys, type ZoomKeys } from '../lib/backend'
import type { Hotkey, HotkeyAction } from '../lib/protocol'
import { Button } from '../ui/controls'
import { HotkeyInput } from '../ui/HotkeyInput'
import type { ControlProps } from './registry'
import { Row, SwitchRow } from './rows'
import { mapHotkey, useSettings } from './store'
import { useSaveApp } from './toggles'

export function MapKey({ ctx, ...text }: ControlProps) {
  const game = ctx.game
  const current = useSettings((s) => mapHotkey(s.app, game))
  const isDefault = useSettings((s) => !game || !s.app?.map_hotkeys[game.id])
  const save = useSaveApp(ctx)
  if (!game) return null
  const set = (hotkey: Hotkey | null) => void save(() => backend.setMapHotkey(game.id, hotkey))
  return (
    <Row {...text}>
      <HotkeyInput value={current} isDefault={isDefault} label={text.label} onChange={set} onReset={() => set(null)} />
    </Row>
  )
}

/** The key for something the map does itself. */
export function actionKey(action: HotkeyAction & keyof ActionKeys): ComponentType<ControlProps> {
  return function ActionKey({ ctx, ...text }) {
    const current = useSettings((s) => s.app?.action_keys[action] ?? null)
    const save = useSaveApp(ctx)
    const set = (key: Hotkey | null) => void save(() => backend.setActionKey(action, key))
    return (
      <Row {...text}>
        <HotkeyInput value={current} action={action} label={text.label} onChange={set} onClear={() => set(null)} />
      </Row>
    )
  }
}

export function BackKey({ ctx, ...text }: ControlProps) {
  const current = useSettings((s) => s.app?.back_key ?? null)
  const save = useSaveApp(ctx)
  const set = (key: Hotkey | null) => void save(() => backend.setBackKey(key))
  return (
    <Row {...text}>
      <HotkeyInput value={current} action="teleport_back" label={text.label} onChange={set} onClear={() => set(null)} />
    </Row>
  )
}

/** Two keys per zoom direction; each can be changed or turned off. */
export function zoomKey(action: HotkeyAction & keyof ZoomKeys): ComponentType<ControlProps> {
  return function ZoomKey({ ctx, ...text }) {
    const keys = useSettings((s) => s.app?.zoom_keys ?? null)
    const save = useSaveApp(ctx)
    if (!keys) return null
    const setSlot = (slot: number, hotkey: Hotkey | null) => {
      const slots: ZoomKeys[typeof action] = [...keys[action]]
      slots[slot] = hotkey
      void save(() => backend.setZoomKeys({ ...keys, [action]: slots }))
    }
    return (
      <Row {...text}>
        {keys[action].map((hotkey, slot) => (
          <HotkeyInput
            key={slot}
            action={action}
            value={hotkey}
            label={t('{{action}} key {{slot}}', { action: text.label, slot: slot + 1 })}
            onChange={(h) => setSlot(slot, h)}
            onClear={() => setSlot(slot, null)}
          />
        ))}
      </Row>
    )
  }
}

export function ResetZoomKeys({ ctx, ...text }: ControlProps) {
  const save = useSaveApp(ctx)
  return (
    <Row {...text}>
      <Button onClick={() => void save(() => backend.setZoomKeys(null))}>{t('Reset')}</Button>
    </Row>
  )
}

export function ControllerOpensMap({ ctx, ...text }: ControlProps) {
  const enabled = useSettings((s) => s.app?.controller_opens_map ?? true)
  const save = useSaveApp(ctx)
  return <SwitchRow {...text} checked={enabled} onChange={(on) => void save(() => backend.setControllerOpensMap(on))} />
}
