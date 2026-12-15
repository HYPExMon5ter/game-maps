import { TriangleAlert } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { t } from '../i18n'
import { useCanTeleport } from '../lib/teleport'
import { useStore } from '../state/store'
import { Button } from './controls'

/** Keep keyboard focus in the warning and make the first action safe. */
export function TravelPrompt() {
  const prompt = useStore((s) => s.travelPrompt)
  const canTeleport = useCanTeleport()
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current
    if (!prompt || !el) return
    el.showModal()
    return () => el.close()
  }, [prompt])

  if (!prompt) return null
  const cancel = () => useStore.setState({ travelPrompt: null })
  const confirm = () => {
    if (!canTeleport || useStore.getState().travelPrompt !== prompt) return
    cancel()
    prompt.proceed()
  }
  return (
    <dialog
      ref={dialog}
      aria-labelledby="travel-title"
      aria-describedby="travel-warning"
      onCancel={cancel}
      className="glass pointer-events-auto m-auto w-[380px] max-w-[90%] rounded-2xl p-5 text-ink backdrop:bg-black/45"
    >
      <h2 id="travel-title" className="flex items-center gap-2 font-display text-[17px] font-semibold">
        <TriangleAlert className="size-5 shrink-0 text-amber-300" /> {t('Teleport to {{area}}?', { area: t(prompt.area) })}
      </h2>
      <p id="travel-warning" className="my-4 text-[14px] leading-relaxed text-ink-dim">{t(prompt.warning)}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button onClick={cancel}>{t('Cancel')}</Button>
        <Button tone="danger" onClick={confirm} disabled={!canTeleport}>{t('Teleport anyway')}</Button>
      </div>
    </dialog>
  )
}
