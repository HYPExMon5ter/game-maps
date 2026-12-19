// The shared controls: buttons, rows, switches, sliders, choices, search and keys. The
// surfaces they're on are in `surfaces.tsx`, colours and sizes in `index.css`.

import { t } from '../i18n'
import { ChevronDown, Search, X } from 'lucide-react'
import { useState, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref, type SelectHTMLAttributes } from 'react'

export function IconButton({
  label,
  active,
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      className={`grid size-8.5 touch:size-10 touch:@max-[800px]:size-9 touch:shrink-0 cursor-pointer place-items-center rounded-control transition active:scale-[0.96] ${
        active ? 'bg-accent text-accent-ink' : 'text-ink hover:bg-hover'
      } disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent disabled:active:scale-100 ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}

/** Consistent close button for cards, popovers and modals. */
export function CloseButton({
  label = t('Close'),
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { label?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={`grid size-7 touch:size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-dim transition-colors hover:bg-hover hover:text-ink ${className}`}
      {...rest}
    >
      <X className="size-4" />
    </button>
  )
}

const TONES = {
  default: 'bg-well text-ink hover:bg-well-strong',
  /** The one thing a card or dialog is for. */
  primary: 'bg-accent text-accent-ink hover:bg-accent-strong',
  danger: 'bg-well text-danger hover:bg-danger-wash',
  /** Without a background, next to others that have one. */
  plain: 'text-ink hover:bg-hover',
  /** Switched on and about the way somewhere: this place is tracked. */
  route: 'bg-route-wash text-route-ink',
  /** Switched on and done with: this pin is found. */
  done: 'bg-live-wash text-live',
}

export function Button({
  tone = 'default',
  small,
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof TONES; small?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      className={`inline-flex cursor-pointer items-center justify-center gap-1.5 text-body leading-tight font-semibold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50 disabled:active:scale-100 ${
        small ? 'min-h-7 rounded-lg px-2.5 py-0.5 touch:min-h-9' : 'min-h-8.5 rounded-control px-3 py-1 touch:min-h-10'
      } ${TONES[tone]} ${className}`}
      {...rest}
    >
      {children}
    </button>
  )
}

/**
 * A button for something that can't be undone: the first click asks (`confirm` replaces
 * its label), the second does it. Looking away (its focus moving on) takes the question back.
 */
export function ConfirmButton({
  confirm,
  onConfirm,
  children,
  ...rest
}: Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick' | 'onBlur'> & { confirm: ReactNode; onConfirm: () => void; children: ReactNode }) {
  const [asking, setAsking] = useState(false)
  return (
    <Button
      tone="danger"
      {...rest}
      onBlur={() => setAsking(false)}
      onClick={() => {
        if (!asking) return setAsking(true)
        setAsking(false)
        onConfirm()
      }}
    >
      {asking ? confirm : children}
    </Button>
  )
}

/** Buttons two to a row that fill the width; an odd one out takes the whole last row. */
export function ButtonGrid({ className = '', ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`grid grid-cols-2 gap-2 [&>:last-child:nth-child(odd)]:col-span-2 ${className}`} {...rest} />
}

/**
 * A full-width row that does something, in lists and menus. `active`: the one the keyboard
 * is on while the focus is elsewhere, in a search field.
 */
export function RowButton({ active, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      className={`flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-control px-2.5 py-1 text-left text-body transition-colors touch:min-h-12 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent ${
        active ? 'bg-well' : 'hover:bg-hover'
      } ${className}`}
      {...rest}
    />
  )
}

/** A keyboard key, as it's written on the keyboard. `solid`: inside a primary button. */
export function Kbd({ solid, children }: { solid?: boolean; children: ReactNode }) {
  return (
    <kbd
      className={`inline-grid h-5 min-w-5 shrink-0 place-items-center rounded-[5px] border border-b-2 px-1 font-sans text-small leading-none font-semibold ${
        solid ? 'border-accent-ink/45' : 'border-line-strong bg-raised text-ink-dim'
      }`}
    >
      {children}
    </kbd>
  )
}

/** A search box. Its clear button only exists while there's something to clear. */
export function SearchField({
  label,
  value,
  onChange,
  className = '',
  ref,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value' | 'type'> & {
  label: string
  value: string
  onChange: (value: string) => void
  ref?: Ref<HTMLInputElement>
}) {
  return (
    <div
      className={`flex h-10 touch:h-12 items-center gap-2 rounded-field bg-raised pr-1.5 pl-3 inset-ring-[1.5px] inset-ring-line-strong focus-within:inset-ring-[2.5px] focus-within:inset-ring-focus ${className}`}
    >
      <Search className="size-4 shrink-0 text-ink-dim" aria-hidden="true" />
      <input
        ref={ref}
        type="search"
        autoComplete="off"
        spellCheck={false}
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-full min-w-0 flex-1 bg-transparent text-name outline-none placeholder:text-ink-dim placeholder:opacity-100"
        {...rest}
      />
      {value && <CloseButton label={t('Clear search')} onClick={() => onChange('')} />}
    </div>
  )
}

export function Slider({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: ReactNode
  value: number
  min: number
  max: number
  step: number
  format?: (v: number) => string
  onChange: (v: number) => void
}) {
  return (
    <label className="block">
      <div className="mb-0.5 flex justify-between gap-3 text-small text-ink-dim">
        <span>{label}</span>
        <span className="tabular-nums text-ink">{format ? format(value) : value}</span>
      </div>
      <input
        type="range"
        className="w-full"
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  )
}

/** A list to choose from, for more options than `Segmented` has room for. Its options are `<option>`s. */
export function Select({
  label,
  onChange,
  className = '',
  children,
  ...rest
}: Omit<SelectHTMLAttributes<HTMLSelectElement>, 'onChange'> & { label: string; onChange: (value: string) => void }) {
  return (
    <span className={`relative inline-flex max-w-full ${className}`}>
      <select
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
        className="h-9 w-full cursor-pointer appearance-none truncate rounded-control bg-well pr-8 pl-3 text-body font-semibold text-ink transition-colors hover:bg-well-strong disabled:cursor-not-allowed disabled:opacity-50 touch:h-11 [&>option]:bg-panel [&>option]:text-ink"
        {...rest}
      >
        {children}
      </select>
      {/* On Linux the style sheet draws one. */}
      <ChevronDown className="pointer-events-none absolute top-1/2 right-2.5 size-4 -translate-y-1/2 in-data-linux:hidden" aria-hidden="true" />
    </span>
  )
}

/** On/off switch. Put it inside a `<label>` (clicking the text toggles it) or give it `label`. */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
  className = '',
}: {
  checked: boolean
  onChange: (v: boolean) => void
  label?: string
  disabled?: boolean
  className?: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-10 shrink-0 cursor-pointer items-center rounded-full p-[3px] transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? 'bg-accent' : 'bg-well-strong inset-ring-[1.5px] inset-ring-line-strong'
      } ${className}`}
    >
      <span className={`size-[18px] rounded-full transition ${checked ? 'translate-x-4 bg-accent-ink' : 'bg-ink-dim'}`} />
    </button>
  )
}

export function Toggle({
  label,
  checked,
  onChange,
  hint,
  disabled,
}: {
  label: ReactNode
  checked: boolean
  onChange: (v: boolean) => void
  hint?: ReactNode
  disabled?: boolean
}) {
  return (
    <label className={`flex items-start justify-between gap-3 py-1 touch:py-2 ${disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}>
      <span>
        <span className="block text-body">{label}</span>
        {hint && <span className="block text-small text-ink-dim">{hint}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} />
    </label>
  )
}

/** A choice between a few options, as a row of buttons. `fill`: as wide as there's room for. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  fill,
  onChange,
}: {
  label: string
  value: T
  options: { id: T; label: string; title?: string }[]
  fill?: boolean
  onChange: (value: T) => void
}) {
  return (
    <div className={`${fill ? 'flex' : 'inline-flex shrink-0'} gap-0.5 rounded-field bg-well p-[3px]`} role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          title={o.title && t(o.title)}
          aria-checked={value === o.id}
          className={`min-h-7 cursor-pointer rounded-[7px] px-2.5 py-0.5 text-body font-semibold transition-colors touch:min-h-9 ${fill ? 'flex-1' : ''} ${
            value === o.id ? 'bg-raised text-accent shadow-[0_1px_2px_var(--color-shade)]' : 'text-ink-dim hover:text-ink'
          }`}
          onClick={() => onChange(o.id)}
        >
          {t(o.label)}
        </button>
      ))}
    </div>
  )
}
