import { errorText, t } from '../i18n'
import { ImagePlus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { backend } from '../lib/backend'
import { controllerInUse } from '../lib/controller'
import { useControllerFocus } from '../lib/focusNav'
import { ASSET_BASE, type Pin } from '../lib/game'
import { isTouch } from '../lib/touch'
import { useStore } from '../state/store'
import { Button, CloseButton, Toggle } from './controls'
import { CategoryIcon } from './CategoryIcon'

const SWATCHES = ['#ffffff', '#ffd166', '#f2994a', '#eb5757', '#f472b6', '#bb6bd9', '#56ccf2', '#2d9cdb', '#6fcf97', '#27ae60']

function useGameIcons(gameId: string | undefined): string[] {
  const [icons, setIcons] = useState<string[]>([])
  useEffect(() => {
    if (!gameId) return
    let cancelled = false
    fetch(`${ASSET_BASE}/games/${encodeURIComponent(gameId)}/icons/game/index.json`)
      .then((r) => (r.ok ? (r.json() as Promise<string[]>) : []))
      .then((names) => !cancelled && setIcons(names.filter((n) => !/Outline/i.test(n))))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [gameId])
  return icons
}

export function PinEditor({ pin, onClose }: { pin: Pin; onClose: () => void }) {
  const game = useStore((s) => s.game)
  const upsert = useStore((s) => s.upsertCustomPin)
  const notify = useStore((s) => s.notify)
  const [draft, setDraft] = useState<Pin>(pin)
  const icons = useGameIcons(game?.id)
  const fileRef = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDivElement>(null)
  useControllerFocus(dialog)
  if (!game) return null
  const category = game.categories.find((c) => c.id === draft.category)

  const upload = async (file: File) => {
    try {
      const ref = await backend.saveUserIcon(file.name, new Uint8Array(await file.arrayBuffer()))
      setDraft((d) => ({ ...d, icon: `user:${ref.replace(/^user\//, '')}` }))
    } catch (e) {
      notify(errorText(e), 'error')
    }
  }

  const save = () => {
    upsert({ ...draft, name: draft.name.trim() || t('Pin') })
    useStore.getState().selectPin(draft.id)
    onClose()
  }

  return (
    <div ref={dialog} data-modal className="pointer-events-auto absolute inset-0 z-30 grid place-items-center bg-well controller:pb-12" role="dialog" aria-modal="true" onMouseDown={onClose}>
      {/* Focusable, so a click on its background keeps the keys here: on the page behind,
          Esc would close the whole map with this still open. */}
      <div
        tabIndex={-1}
        className="glass surface-in scroll-thin max-h-[calc(100%-24px)] w-[420px] max-w-[calc(100%-24px)] overflow-y-auto rounded-card p-5 outline-none"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation()
          if (e.key === 'Escape') onClose()
          // Only from a text field: on a button, a swatch or the list, Enter means that control.
          const field = e.target as HTMLInputElement
          if (e.key === 'Enter' && field.tagName === 'INPUT' && field.type !== 'color' && field.type !== 'file') save()
        }}
      >
        <div className="mb-4 flex items-center gap-3">
          <CategoryIcon gameId={game.id} category={category} icon={draft.icon} color={draft.color} size={40} />
          <h2 className="font-display flex-1 text-[17px] font-semibold">{pin.custom && pin.name !== t('New pin') ? t('Edit pin') : t('New pin')}</h2>
          <CloseButton className="-mr-1" onClick={onClose} />
        </div>

        <label className="mb-3 block">
          <span className="mb-1 block text-small text-ink-dim">{t('Name')}</span>
          <input
            autoFocus={!isTouch() && !controllerInUse()}
            data-first
            value={draft.name}
            onFocus={(e) => e.target.select()}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            className="w-full rounded-lg border border-line bg-well px-3 py-2 text-body outline-none focus:border-focus"
          />
        </label>

        <label className="mb-3 block">
          <span className="mb-1 block text-small text-ink-dim">{t('Notes')}</span>
          <textarea
            rows={2}
            value={draft.description ?? ''}
            onChange={(e) => setDraft({ ...draft, description: e.target.value || undefined })}
            className="w-full resize-none rounded-lg border border-line bg-well px-3 py-2 text-body outline-none focus:border-focus"
          />
        </label>

        <label className="mb-3 block">
          <span className="mb-1 block text-small text-ink-dim">{t('Category')}</span>
          <select
            value={draft.category}
            onChange={(e) => setDraft({ ...draft, category: e.target.value })}
            className="w-full cursor-pointer rounded-lg border border-line bg-panel px-3 py-2 text-body outline-none transition-colors focus:border-focus"
          >
            {game.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {t(c.name)}
              </option>
            ))}
          </select>
        </label>

        <div className="mb-3">
          <span className="mb-1.5 block text-small text-ink-dim">{t('Color')}</span>
          <div className="flex flex-wrap gap-1.5">
            <button
              className={`h-6 touch:h-9 rounded-full px-2 touch:px-3 text-small ring-1 ${!draft.color ? 'ring-accent' : 'ring-line'}`}
              onClick={() => setDraft({ ...draft, color: undefined })}
            >
              {t('Category')}
            </button>
            {SWATCHES.map((c) => (
              <button
                key={c}
                aria-label={t('Color {{color}}', { color: c })}
                className={`size-6 touch:size-9 rounded-full ring-2 ${draft.color === c ? 'ring-accent' : 'ring-transparent'}`}
                style={{ background: c }}
                onClick={() => setDraft({ ...draft, color: c })}
              />
            ))}
            {/* The system's own dialogs, here and for a file, don't work with a controller. */}
            <label
              className="relative size-6 touch:size-9 controller:hidden cursor-pointer overflow-hidden rounded-full ring-1 ring-line transition-transform hover:scale-105"
              title={t('Custom color')}
              style={{ background: draft.color ?? category?.color ?? '#ffffff' }}
            >
              <input
                type="color"
                aria-label={t('Custom color')}
                value={draft.color ?? category?.color ?? '#ffffff'}
                onChange={(e) => setDraft({ ...draft, color: e.target.value })}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
              />
            </label>
          </div>
        </div>

        {!game?.singlePlayer && (
          <div className="mb-3">
            <Toggle
              label={t('Share with players on this server')}
              hint={t('Others running Game Maps in your game see it while you\'re both connected')}
              checked={!!draft.shared}
              onChange={(shared) => setDraft({ ...draft, shared: shared || undefined })}
            />
          </div>
        )}

        <div className="mb-5">
          <span className="mb-1.5 block text-small text-ink-dim">{t('Icon')}</span>
          <div className="scroll-thin grid max-h-[132px] grid-cols-9 touch:grid-cols-8 gap-1.5 overflow-y-auto p-0.5">
            <button
              title={t('Category icon')}
              className={`grid aspect-square touch:col-span-2 touch:aspect-auto place-items-center rounded-lg text-small touch:text-small ring-1 ${!draft.icon ? 'ring-accent' : 'ring-line'}`}
              onClick={() => setDraft({ ...draft, icon: undefined })}
            >
              {t('Auto')}
            </button>
            {icons.map((name) => (
              <button
                key={name}
                title={name}
                className={`grid aspect-square place-items-center rounded-lg bg-well ring-1 ${draft.icon === `game:${name}` ? 'ring-accent' : 'ring-line'}`}
                onClick={() => setDraft({ ...draft, icon: `game:${name}` })}
              >
                <img src={`${ASSET_BASE}/games/${game.id}/icons/game/${name}.png`} alt="" className="size-[62%] object-contain" />
              </button>
            ))}
            <button
              title={t('Upload an image')}
              className={`grid controller:hidden aspect-square place-items-center rounded-lg ring-1 ${draft.icon?.startsWith('user:') ? 'ring-accent' : 'ring-line'}`}
              onClick={() => fileRef.current?.click()}
            >
              <ImagePlus className="size-4 text-ink-dim" />
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            accept="image/png,image/webp,image/jpeg,image/svg+xml"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0]
              if (f) void upload(f)
              e.target.value = ''
            }}
          />
        </div>

        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>{t('Cancel')}</Button>
          <Button tone="primary" onClick={save}>
            {t('Save pin')}
          </Button>
        </div>
      </div>
    </div>
  )
}
