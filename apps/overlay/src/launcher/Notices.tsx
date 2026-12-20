// What the launcher has to say above the games: an update, what went wrong, which games it
// found, and what's in the way of the game that's running.

import { AlertTriangle, Download, ExternalLink, FolderPlus, Info, Loader2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { t } from '../i18n'
import { backend, type GameEntry, type SetupChecks, type UpdateState } from '../lib/backend'
import { ON_LINUX } from '../lib/platform'
import { finishOnboarding, useSettings } from '../settings/store'
import { Button, CloseButton } from '../ui/controls'
import { useDetection } from './detection'
import { gamesFoundNote, installedIds, updateView } from './view'

export type RunAction = (action: () => Promise<unknown>) => void

function Notice({ tone = 'info', icon, role, children }: { tone?: 'info' | 'error'; icon: ReactNode; role?: 'alert' | 'status'; children: ReactNode }) {
  return (
    <div role={role} className={`flex items-start gap-3 rounded-card px-3.5 py-2.5 text-body ${tone === 'error' ? 'bg-danger-wash' : 'bg-well'}`}>
      <span className={`mt-2 shrink-0 ${tone === 'error' ? 'text-danger' : 'text-ink'}`}>{icon}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2">{children}</div>
    </div>
  )
}

/** Wide enough to be read; what's beside it goes below first. */
const TEXT = 'min-w-48 flex-1 py-1.5 select-text break-words'

export function UpdateNotice({ update, autoUpdate, onAction }: { update: UpdateState | null; autoUpdate: boolean; onAction: RunAction }) {
  const [open, setOpen] = useState(false)
  const view = update && updateView(update, autoUpdate)
  if (!view) return null
  const notes = update.state === 'available' ? update.notes?.trim() : undefined
  const progress = update.state === 'downloading' && update.total ? update.received / update.total : null
  return (
    <Notice role="status" tone={view.tone === 'error' ? 'error' : 'info'} icon={view.busy ? <Loader2 className="size-4 animate-spin" /> : <Download className="size-4" />}>
      <p className={TEXT}>{view.text}</p>
      {notes && (
        <Button tone="plain" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t("What's new")}
        </Button>
      )}
      {view.canInstall && (
        <Button tone="primary" onClick={() => onAction(backend.installUpdate)}>
          {t('Update now')}
        </Button>
      )}
      {progress !== null && <ProgressBar value={progress} />}
      {open && notes && <p className="scroll-thin max-h-48 w-full overflow-y-auto border-t border-line pt-2 pb-1 whitespace-pre-wrap select-text">{notes}</p>}
    </Notice>
  )
}

export function ProgressBar({ value }: { value: number }) {
  return (
    <span className="block h-1.5 w-full overflow-hidden rounded-full bg-well-strong">
      <span className="block h-full rounded-full bg-ink transition-[width]" style={{ width: `${value * 100}%` }} />
    </span>
  )
}

export function ErrorNotice({ error, onDismiss }: { error: string; onDismiss: () => void }) {
  return (
    <Notice role="alert" tone="error" icon={<AlertTriangle className="size-4" />}>
      <p className={TEXT}>{error}</p>
      <CloseButton label={t('Dismiss')} className="-mr-1 self-start" onClick={onDismiss} />
    </Notice>
  )
}

/** Once: the launcher shows only the games found on this computer, and how to see the rest. */
export function GamesFoundNote({ games, onAction }: { games: GameEntry[]; onAction: RunAction }) {
  const seen = useSettings((s) => s.ui.onboarding.gamesFound)
  const showAll = useSettings((s) => s.ui.showAllGames)
  const detection = useDetection()
  const text = seen ? null : gamesFoundNote(games, detection, showAll)
  if (!text) return null
  const noneFound = !games.some((g) => installedIds(detection)?.has(g.id))
  const addFolder = async () => {
    const saved = await backend.addGameFolder()
    if (saved) useSettings.getState().setApp(saved)
    finishOnboarding('gamesFound')
  }
  return (
    <Notice role="status" icon={<Info className="size-4" />}>
      <p className={TEXT}>{text}</p>
      {noneFound ? (
        <Button onClick={() => onAction(addFolder)}>
          <FolderPlus className="size-4" /> {t('Add a folder')}
        </Button>
      ) : (
        <Button
          onClick={() => {
            useSettings.getState().setUi({ showAllGames: true })
            finishOnboarding('gamesFound')
          }}
        >
          {t('Show all games')}
        </Button>
      )}
      <Button tone="primary" onClick={() => finishOnboarding('gamesFound')}>
        {t('Got it')}
      </Button>
    </Notice>
  )
}

/** Setup checks for the running game; Windows only reports some of them over time. */
export function useSetupChecks(gameId: string | null): SetupChecks | null {
  const [checks, setChecks] = useState<SetupChecks | null>(null)
  // On Linux a game can run without being found: as its Linux version.
  const running = gameId !== null || ON_LINUX
  useEffect(() => {
    if (!running) return
    // A check that fails (the app is closing) keeps the last answer.
    const poll = () => void backend.setupChecks().then(setChecks, () => {})
    poll()
    const id = setInterval(poll, 2000)
    return () => clearInterval(id)
  }, [running, gameId])
  return running ? checks : null
}

/** What keeps the running game from being connected to, or the map from showing over it. */
export function SetupNotices({ games, runningId, checks, onAction }: { games: GameEntry[]; runningId: string | null; checks: SetupChecks | null; onAction: RunAction }) {
  if (!checks) return null
  const nameOf = (id: string | null) => games.find((g) => g.id === id)?.name
  const running = nameOf(runningId)
  const linuxBuild = nameOf(checks.linux_build)
  const texts = running
    ? [
        checks.no_compositor && t("Your desktop can't show see-through windows, so the mini-map and markers stay hidden over {{game}}. Turn on compositing in your desktop's settings.", { game: running }),
        checks.needs_admin && t("{{game}} is running as administrator, so Game Maps can't connect to it. Quit Game Maps from the tray, then right-click it and choose Run as administrator.", { game: running }),
        checks.map_outdated && t('{{game}} has updated since its map was made, so some pins may be out of place until the map catches up.', { game: running }),
        checks.exclusive_fullscreen && t("{{game}} is in exclusive fullscreen, which hides the map. In the game's display settings, select borderless fullscreen.", { game: running }),
      ].filter((text) => text !== false)
    : []
  return (
    <>
      {linuxBuild && (
        <Notice icon={<AlertTriangle className="size-4" />}>
          <p className={TEXT}>
            {t("This is the Linux version of {{game}}, and Game Maps can only connect to the Windows one. To switch, open the game's properties in Steam, then Compatibility, and choose a Proton version. The two versions keep their saves in different places, so check first that yours are in Steam Cloud or backed up.", { game: linuxBuild })}
          </p>
          <Button className="bg-well-strong" onClick={() => onAction(() => backend.openSteamProperties(checks.linux_build!))}>
            <ExternalLink className="size-4" /> {t('Open its properties in Steam')}
          </Button>
        </Notice>
      )}
      {texts.map((text) => (
        <Notice key={text} icon={<AlertTriangle className="size-4" />}>
          <p className={TEXT}>{text}</p>
        </Notice>
      ))}
    </>
  )
}
