// Which games the launcher shows: those found on this computer, or all of them, and folders
// to look in for games no store knows about.

import { FolderPlus, X } from 'lucide-react'
import { errorText, t } from '../i18n'
import { useDetection } from '../launcher/detection'
import { detectionText } from '../launcher/view'
import { backend } from '../lib/backend'
import { Button, IconButton } from '../ui/controls'
import type { ControlProps } from './registry'
import { Row, SwitchRow } from './rows'
import { useSettings } from './store'
import { useSaveApp } from './toggles'

export function ShowAllGames({ ctx: _ctx, ...text }: ControlProps) {
  const showAll = useSettings((s) => s.ui.showAllGames)
  const games = useSettings((s) => s.games)
  const setUi = useSettings((s) => s.setUi)
  const detection = useDetection()
  return <SwitchRow {...text} hint={[text.hint, detectionText(games, detection)].filter(Boolean).join(' ')} checked={showAll} onChange={(on) => setUi({ showAllGames: on })} />
}

export function GameFolders({ ctx, ...text }: ControlProps) {
  const folders = useSettings((s) => s.app?.game_folders ?? [])
  const missing = useDetection()?.missing_folders ?? []
  const save = useSaveApp(ctx)
  const add = () =>
    void backend.addGameFolder().then(
      (saved) => saved && useSettings.getState().setApp(saved),
      (e: unknown) => ctx.onError(errorText(e)),
    )
  return (
    <div className="pb-1.5">
      <Row {...text}>
        <Button onClick={add}>
          <FolderPlus className="size-4" /> {t('Add a folder')}
        </Button>
      </Row>
      {folders.length > 0 && (
        <ul aria-label={text.label} className="flex flex-col gap-1">
          {folders.map((folder) => (
            <li key={folder} className="flex min-h-9 items-center gap-2 rounded-control bg-well py-1 pr-1 pl-3 text-body">
              <span className="min-w-0 flex-1 truncate select-text" title={folder}>
                {folder}
              </span>
              {missing.includes(folder) && <span className="shrink-0 text-small text-ink-dim">{t('Not found')}</span>}
              <IconButton label={t('Remove {{name}}', { name: folder })} onClick={() => void save(() => backend.removeGameFolder(folder))}>
                <X className="size-4" />
              </IconButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
