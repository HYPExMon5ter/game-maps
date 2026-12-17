import { t } from '../i18n'
import { BookmarkPlus, Check, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { applyFilterSet, deleteFilterSet, matchingFilterSet, saveFilterSet } from '../lib/filterSets'
import { useStore } from '../state/store'

const MAX_NAME = 32

/** Named category filters to switch between, above the categories. */
export function FilterSets() {
  const filterSets = useStore((s) => s.user.filterSets)
  const hiddenCategories = useStore((s) => s.user.hiddenCategories)
  const shownCategories = useStore((s) => s.user.shownCategories)
  const categories = useStore((s) => s.game?.categories ?? null)
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const active = useMemo(
    () => (categories ? matchingFilterSet(filterSets, categories, { hiddenCategories, shownCategories }) : undefined),
    [filterSets, categories, hiddenCategories, shownCategories],
  )
  if (!categories) return null

  const save = () => {
    if (name.trim()) saveFilterSet(name.trim())
    setName('')
    setNaming(false)
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5 px-2 pb-1.5">
      {filterSets.map((set) => (
        <span
          key={set.id}
          data-active={set.id === active?.id || undefined}
          className={`group flex items-center rounded-full text-[12px] ring-1 transition-colors ${
            set.id === active?.id ? 'bg-accent/20 text-ink ring-accent' : 'text-ink-dim ring-line hover:text-ink'
          }`}
        >
          <button
            type="button"
            className="max-w-[150px] cursor-pointer truncate py-0.5 touch:py-1.5 pl-2.5 pr-2.5 group-hover:pr-1"
            aria-pressed={set.id === active?.id}
            onClick={() => applyFilterSet(set)}
          >
            {set.name}
          </button>
          {/* Out of the way until the view is pointed at, or picked on a touch screen: it sits
              right beside the name. */}
          <button
            type="button"
            className="hidden cursor-pointer pr-1.5 touch:py-2 touch:pl-1 touch:pr-2.5 text-ink-faint hover:text-ink touch:group-data-active:inline-flex group-hover:inline-flex group-has-focus-visible:inline-flex controller:group-focus-within:inline-flex"
            aria-label={t('Delete {{name}}', { name: set.name })}
            title={t('Delete {{name}}', { name: set.name })}
            onClick={() => deleteFilterSet(set.id)}
          >
            <X className="size-3" />
          </button>
        </span>
      ))}
      {naming ? (
        <div className="flex min-w-0 flex-1 items-center gap-1 rounded-full bg-panel-raised pl-2.5 pr-1 ring-1 ring-accent">
          <input
            autoFocus
            className="min-w-0 flex-1 bg-transparent py-0.5 touch:py-1.5 text-[12px] outline-none placeholder:text-ink-faint"
            placeholder={t('Name this view')}
            maxLength={MAX_NAME}
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Enter') save()
              if (e.key === 'Escape') {
                setName('')
                setNaming(false)
              }
            }}
          />
          <button
            type="button"
            className="grid size-5 touch:size-8 shrink-0 cursor-pointer place-items-center rounded-full text-accent hover:bg-accent/20"
            aria-label={t('Save view')}
            title={t('Save view')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={save}
          >
            <Check className="size-3" />
          </button>
        </div>
      ) : (
        <button
          type="button"
          className="flex cursor-pointer items-center gap-1 rounded-full px-1.5 py-0.5 touch:py-1.5 text-[12px] text-ink-dim transition-colors hover:bg-panel-raised hover:text-ink"
          title={t('Save the categories shown now, to come back to in one click')}
          onClick={() => setNaming(true)}
        >
          <BookmarkPlus className="size-3.5" /> {t('Save view')}
        </button>
      )}
    </div>
  )
}
