// Who made what The Long Dark's guide shows, and the licences of its fonts, read on demand.

import { useState } from 'react'
import { t } from '../../i18n'

/** The licence and notice files under `assets/licenses/`, each its own small chunk. */
const LICENSES = import.meta.glob<string>('./assets/licenses/*.txt', { query: '?raw', import: 'default' })

const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1)

export function About() {
  return (
    <div className="grid gap-2 text-small">
      <p className="font-display text-[15px] font-semibold text-ink">{t('About the guide')}</p>
      <p>{t("The guide's paper, journal and terminal come from TLD Companion by XAHTEP (github.com/XAHTEP-BNA/TLD-Companion).")}</p>
      <p>{t('Fonts: Golos Text and NeverSmile (SIL Open Font License 1.1), DejaVu Sans Mono (DejaVu Fonts License) and Nozhik (free use, by its author).')}</p>
      <p className="text-ink-dim">{t("The Long Dark, its pictures and its text belong to Hinterland Studio. The guide is made from the game's files and isn't affiliated with Hinterland.")}</p>
      <Licenses />
    </div>
  )
}

function Licenses() {
  const [open, setOpen] = useState<string | null>(null)
  const [text, setText] = useState<Record<string, string>>({})
  const show = (path: string) => {
    setOpen(open === path ? null : path)
    if (!(path in text)) void LICENSES[path]().then((body) => setText((all) => ({ ...all, [path]: body })))
  }
  return (
    <div className="grid gap-1 border-t border-line pt-2">
      <p className="font-semibold text-ink">{t('Licences and notices')}</p>
      {Object.keys(LICENSES)
        .sort()
        .map((path) => (
          <div key={path}>
            <button type="button" aria-expanded={open === path} className="cursor-pointer text-left underline-offset-2 hover:underline" onClick={() => show(path)}>
              {fileName(path)}
            </button>
            {open === path && <pre className="scroll-thin mt-1 max-h-56 overflow-auto rounded-field bg-well p-2 font-mono text-[11px] whitespace-pre-wrap select-text">{text[path] ?? '…'}</pre>}
          </div>
        ))}
    </div>
  )
}
