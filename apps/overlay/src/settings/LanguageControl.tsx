import { Download, Upload } from 'lucide-react'
import { useRef, useState } from 'react'
import { activeLocale, errorText, languagePack, languageTemplate, LANGUAGE_PACK_KEY, MAX_LANGUAGE_BYTES, parseLanguageFile, selectLanguage, t, useLanguage } from '../i18n'
import { LANGUAGE_IDS, LANGUAGES, type Language } from '../i18n/languages'
import { backend } from '../lib/backend'
import { deleteKey, setKey } from '../state/kv'
import { Button, ConfirmButton, Select } from '../ui/controls'
import type { ControlProps } from './registry'
import { Row } from './rows'
import { useSettings } from './store'

/** The language, and translations the player made or got from someone. */
export function LanguageControl({ label, hint, ctx }: ControlProps) {
  useLanguage()
  const pack = languagePack()
  const choice = useSettings((s) => s.ui.language)
  const setUi = useSettings((s) => s.setUi)
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const change = (language: Language) => {
    setError('')
    setUi({ language })
  }
  const read = async (file: File) => {
    setBusy(true)
    try {
      if (file.size > MAX_LANGUAGE_BYTES) throw new Error(t('Language files must be 1 MB or smaller'))
      const next = await parseLanguageFile(await file.text())
      await setKey(LANGUAGE_PACK_KEY, next)
      await selectLanguage('custom', next)
      change('custom')
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const remove = async () => {
    const base = activeLocale()
    await deleteKey(LANGUAGE_PACK_KEY)
    await selectLanguage(base, null)
    change(base)
  }
  const save = async () => {
    const template = await languageTemplate(activeLocale())
    if (choice === 'custom' && pack) {
      template.name = pack.name
      Object.assign(template.messages, pack.messages)
    }
    await backend.saveTextFile('game-maps-language.json', JSON.stringify(template, null, 2))
  }

  return (
    <div className="pb-1.5">
      <Row label={label}>
        <Select label={label} value={choice === 'custom' && !pack ? 'en' : (choice ?? 'en')} onChange={(id) => change(id as Language)} disabled={busy}>
          {LANGUAGE_IDS.map((id) => <option key={id} lang={id} value={id}>{LANGUAGES[id]}</option>)}
          {pack && <option value="custom">{pack.name}</option>}
        </Select>
      </Row>
      <Button small aria-expanded={open} onClick={() => setOpen(!open)}>
        {t('Custom translations')}
      </Button>
      {open && (
        <div className="pt-1.5">
          <p className="pb-2 text-small text-ink-dim">{hint}</p>
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => void save().catch((e: unknown) => ctx.onError(errorText(e)))}><Download className="size-4 shrink-0" />{t('Save template')}</Button>
            <Button disabled={busy} onClick={() => input.current?.click()}><Upload className="size-4 shrink-0" />{pack ? t('Replace file') : t('Import file')}</Button>
            {pack && <ConfirmButton disabled={busy} confirm={t('Remove translation?')} onConfirm={() => void remove().catch((e: unknown) => ctx.onError(errorText(e)))}>{t('Remove {{name}}', { name: pack.name })}</ConfirmButton>}
          </div>
        </div>
      )}
      <input ref={input} type="file" accept=".json,application/json" hidden onChange={(e) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (file) void read(file)
      }} />
      {error && <p role="alert" className="mt-2 text-small break-words text-danger">{error}</p>}
    </div>
  )
}
