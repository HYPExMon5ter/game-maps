// Controls for settings that are one value: a switch or a slider that reads and writes it.

import { useCallback, type ComponentType } from 'react'
import { errorText } from '../i18n'
import type { AppSettings } from '../lib/backend'
import { gameSettings, type GameSettings, type HudSettings, type Settings } from './model'
import type { ControlProps, SettingsContext } from './registry'
import { SliderRow, SwitchRow } from './rows'
import { useSettings } from './store'

export const pct = (v: number) => `${Math.round(v * 100)}%`

type Flags<T> = { [K in keyof T]: T[K] extends boolean ? K : never }[keyof T]
export type GameFlag = Flags<GameSettings>

/** A switch for a setting for every game. */
export function uiToggle(key: Flags<Settings>): ComponentType<ControlProps> {
  return function UiToggle({ ctx: _ctx, ...text }) {
    const checked = useSettings((s) => s.ui[key])
    const setUi = useSettings((s) => s.setUi)
    return <SwitchRow {...text} checked={checked} onChange={(v) => setUi({ [key]: v })} />
  }
}

/** One for the mini-map, or what else is drawn over the game. */
export function hudToggle(key: Flags<HudSettings>): ComponentType<ControlProps> {
  return function HudToggle({ ctx: _ctx, ...text }) {
    const checked = useSettings((s) => s.ui.hud[key])
    const setHud = useSettings((s) => s.setHud)
    return <SwitchRow {...text} checked={checked} onChange={(v) => setHud({ [key]: v })} />
  }
}

/** One for the panel's game. `requires`: another that has to be on for it. */
export function gameToggle(key: GameFlag, requires?: GameFlag): ComponentType<ControlProps> {
  return function GameToggle({ ctx, ...text }) {
    const id = ctx.game?.id
    const checked = useSettings((s) => gameSettings(s.ui, id)[key])
    const enabled = useSettings((s) => !requires || gameSettings(s.ui, id)[requires])
    const setGameSettings = useSettings((s) => s.setGameSettings)
    if (!id) return null
    return <SwitchRow {...text} checked={checked} disabled={!enabled} onChange={(v) => setGameSettings(id, { [key]: v })} />
  }
}

export function pinSizeSlider(key: 'pinSize' | 'focusSize', range: { min: number; max: number }): ComponentType<ControlProps> {
  return function PinSizeSlider({ ctx: _ctx, ...text }) {
    const value = useSettings((s) => s.ui[key])
    const setUi = useSettings((s) => s.setUi)
    return <SliderRow {...text} value={value} {...range} step={0.05} format={pct} onChange={(v) => setUi({ [key]: v })} />
  }
}

/** Saves a setting the backend keeps, with the store in step and failures reported. */
export function useSaveApp(ctx: SettingsContext) {
  const setApp = useSettings((s) => s.setApp)
  return useCallback(
    (save: () => Promise<AppSettings>) =>
      save()
        .then(setApp)
        .catch((e: unknown) => ctx.onError(errorText(e))),
    [setApp, ctx],
  )
}
