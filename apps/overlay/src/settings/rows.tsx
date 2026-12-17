// What settings look like: a name, what it does, and the control beside or below it.

import { createContext, useContext, type ReactNode } from 'react'
import { t } from '../i18n'
import { Select, Slider, Switch } from '../ui/controls'

/** The game that settings kept per game are for, where the player can choose it. */
export const ScopeName = createContext<string | null>(null)

export interface RowProps {
  label: string
  hint?: string
  /** Kept for each game. */
  perGame?: boolean
}

/** In the launcher, where the game is chosen above, a setting of its own says so. */
function Text({ label, hint, perGame }: RowProps) {
  const game = useContext(ScopeName)
  return (
    <span className="min-w-0">
      <span className="block text-name leading-snug font-[540]">
        {label}
        {perGame && game && <span className="ml-2 rounded-md bg-well px-1.5 py-px text-small whitespace-nowrap text-ink-dim">{game}</span>}
      </span>
      {hint && <span className="mt-0.5 block text-small leading-snug text-ink-dim">{hint}</span>}
    </span>
  )
}

/** The control goes to the next line where there's no room beside the text. */
export function Row({ children, ...text }: RowProps & { children?: ReactNode }) {
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-1.5 py-1.5">
      <div className="min-w-[9.5rem] flex-1">
        <Text {...text} />
      </div>
      {children && <div className="flex max-w-full flex-wrap items-center gap-1.5">{children}</div>}
    </div>
  )
}

export function SwitchRow({ checked, onChange, disabled, ...text }: RowProps & { checked: boolean; onChange: (on: boolean) => void; disabled?: boolean }) {
  return (
    <label className={`flex min-h-11 items-center justify-between gap-4 py-1.5 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
      <Text {...text} />
      <Switch label={text.label} checked={checked} onChange={onChange} disabled={disabled} />
    </label>
  )
}

export function SliderRow({ label, hint, perGame, ...slider }: RowProps & { value: number; min: number; max: number; step: number; format: (value: number) => string; onChange: (value: number) => void }) {
  return (
    <div className="py-1.5">
      <Slider label={<span className="text-ink"><Text label={label} hint={hint} perGame={perGame} /></span>} {...slider} />
    </div>
  )
}

/** A choice in words too long to go next to each other. */
export function SelectRow<T extends string>({ value, options, onChange, ...text }: RowProps & { value: T; options: readonly { id: T; label: string }[]; onChange: (value: T) => void }) {
  return (
    <Row {...text}>
      <Select label={text.label} value={value} onChange={(v) => onChange(v as T)}>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {t(o.label)}
          </option>
        ))}
      </Select>
    </Row>
  )
}
