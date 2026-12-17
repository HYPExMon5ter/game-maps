// Small shared UI primitives.

import { t } from '../i18n'
import { X } from 'lucide-react'
import { useState, type ButtonHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react'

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
      className={`grid size-9 touch:size-10 touch:@max-[800px]:size-9 touch:shrink-0 cursor-pointer place-items-center rounded-lg transition active:scale-[0.96] ${
        active ? 'bg-accent text-accent-ink' : 'text-ink-dim hover:bg-panel-raised hover:text-ink'
      } disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent disabled:active:scale-100 ${className}`}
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
      className={`grid size-7 touch:size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-ink-faint transition-colors hover:bg-panel-raised hover:text-ink ${className}`}
      {...rest}
    >
      <X className="size-4" />
    </button>
  )
}

export function Button({
  tone = 'default',
  className = '',
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'default' | 'primary' | 'danger'; children: ReactNode }) {
  const tones = {
    default: 'bg-panel-raised text-ink hover:bg-white/12',
    primary: 'bg-accent text-accent-ink hover:brightness-110',
    danger: 'bg-danger/15 text-danger hover:bg-danger/25',
  }
  return (
    <button
      type="button"
      className={`inline-flex cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 touch:py-2 text-[13px] font-semibold transition active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-40 disabled:active:scale-100 ${tones[tone]} ${className}`}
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
      <div className="mb-1 flex justify-between text-[12px] text-ink-dim">
        <span>{label}</span>
        <span className="tabular-nums text-ink">{format ? format(value) : value}</span>
      </div>
      <input
        type="range"
        className="w-full accent-[var(--color-accent)]"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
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
      className={`relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-40 ${
        checked ? 'bg-accent' : 'bg-white/18'
      } ${className}`}
    >
      <span className={`size-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-[18px]' : 'translate-x-0.5'}`} />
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
        <span className="block text-[13px]">{label}</span>
        {hint && <span className="block text-[11px] text-ink-faint">{hint}</span>}
      </span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} />
    </label>
  )
}

/** A choice between a few options, as a row of buttons. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  tone = 'accent',
  onChange,
}: {
  label: string
  value: T
  options: { id: T; label: string; title?: string }[]
  tone?: 'accent' | 'subtle'
  onChange: (value: T) => void
}) {
  const active = tone === 'accent' ? 'bg-accent text-accent-ink' : 'bg-white/15 text-ink'
  return (
    <div className="inline-flex shrink-0 rounded-lg bg-black/30 p-0.5" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          title={o.title && t(o.title)}
          aria-checked={value === o.id}
          className={`cursor-pointer rounded-md px-2.5 py-1 touch:py-2 text-[12px] font-semibold transition-colors ${
            value === o.id ? active : 'text-ink-dim hover:text-ink'
          }`}
          onClick={() => onChange(o.id)}
        >
          {typeof o.label === 'string' ? t(o.label) : o.label}
        </button>
      ))}
    </div>
  )
}
