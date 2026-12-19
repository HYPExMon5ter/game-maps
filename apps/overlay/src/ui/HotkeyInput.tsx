// Click-to-rebind key field, drawn like the key on the keyboard.

import { t } from '../i18n'
import { X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { hotkeyLabel, vkFromCode } from '../lib/keys'
import type { Hotkey, HotkeyAction } from '../lib/protocol'
import { Button, CloseButton } from './controls'

export function HotkeyInput({
  value,
  action = 'toggle_map',
  isDefault = true,
  onChange,
  onReset,
  onClear,
  label,
}: {
  /** Current binding (the override, or the default); null when turned off. */
  value: Hotkey | null
  action?: HotkeyAction
  isDefault?: boolean
  onChange: (hotkey: Hotkey) => void
  /** Goes back to the default; offered while `isDefault` is false. */
  onReset?: () => void
  /** Turns the binding off; offered while one is set. */
  onClear?: () => void
  /** What the key does. */
  label: string
}) {
  const [capturing, setCapturing] = useState(false)
  const field = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!capturing) return
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') return setCapturing(false)
      const vk = vkFromCode(e.code)
      if (vk === null) return // modifier on its own, or an unsupported key: keep waiting
      onChange({ action, vk, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey })
      setCapturing(false)
    }
    // Clicking elsewhere cancels, in this window or another: the next key typed is meant
    // for whatever was clicked.
    const cancel = () => setCapturing(false)
    const onPointer = (e: PointerEvent) => {
      if (!field.current?.contains(e.target as Node)) cancel()
    }
    window.addEventListener('keydown', onKey, { capture: true })
    window.addEventListener('blur', cancel)
    document.addEventListener('pointerdown', onPointer, { capture: true })
    return () => {
      window.removeEventListener('keydown', onKey, { capture: true })
      window.removeEventListener('blur', cancel)
      document.removeEventListener('pointerdown', onPointer, { capture: true })
    }
  }, [capturing, onChange, action])

  const key = capturing ? t('Press a key…') : value ? hotkeyLabel(value) : t('Off')
  return (
    <div className="flex items-center gap-1" ref={field}>
      {onReset && !isDefault && !capturing && (
        <Button small tone="plain" onClick={onReset}>
          {t('Reset')}
        </Button>
      )}
      {onClear && value && !capturing && (
        <CloseButton label={t('Turn off {{key}}', { key: label })} onClick={onClear}>
          <X className="size-3.5" />
        </CloseButton>
      )}
      <button
        type="button"
        title={t('Click, then press the key you want (Esc cancels)')}
        aria-label={`${label}: ${key}`}
        aria-pressed={capturing}
        onClick={() => setCapturing((c) => !c)}
        className={`h-8 min-w-11 cursor-pointer rounded-lg border border-b-3 px-2.5 text-body leading-none font-semibold transition-colors touch:h-11 ${
          capturing ? 'border-accent bg-accent text-accent-ink' : `border-line-strong bg-raised hover:bg-hover ${value ? '' : 'text-ink-dim'}`
        }`}
      >
        {key}
      </button>
    </div>
  )
}
