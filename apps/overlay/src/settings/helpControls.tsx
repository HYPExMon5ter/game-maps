// When something doesn't work: what the connection says, a report to send, and files for
// those who make maps or the app.

import { ExternalLink, FileText, FolderOpen } from 'lucide-react'
import { useEffect, useState } from 'react'
import { errorText, t } from '../i18n'
import { agentLogs } from '../lib/agentLogs'
import { backend, events } from '../lib/backend'
import type { AgentLog } from '../lib/protocol'
import { saveProblemReport } from '../lib/report'
import { useBackendState } from '../state/backendState'
import { Button } from '../ui/controls'
import type { ControlProps } from './registry'
import { Row } from './rows'

const useLinkStatus = () => useBackendState(events.status, backend.status)

export function ProblemReport({ ctx, ...text }: ControlProps) {
  const [saved, setSaved] = useState(false)
  const save = () => {
    setSaved(false)
    saveProblemReport()
      .then(setSaved)
      .catch((e: unknown) => ctx.onError(errorText(e)))
  }
  return (
    <div className="pb-1.5">
      <Row {...text}>
        <Button onClick={save}>
          <FileText className="size-4" /> {t('Save report')}
        </Button>
        <Button onClick={() => void backend.openIssuePage().catch((e: unknown) => ctx.onError(errorText(e)))}>
          <ExternalLink className="size-4" /> {t('Open issues page')}
        </Button>
      </Row>
      {saved && <p className="text-small text-ink-dim">{t('Saved. Attach the file to a new issue, or send it to whoever is helping you.')}</p>}
    </div>
  )
}

/** What the agent in the game last said. */
function AgentMessages() {
  const [logs, setLogs] = useState<AgentLog[]>(agentLogs)
  useEffect(() => {
    const id = setInterval(() => setLogs(agentLogs()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <pre className="scroll-thin max-h-40 overflow-auto rounded-control bg-well px-3 py-2 font-mono text-small leading-relaxed whitespace-pre-wrap text-ink-dim select-text">
      {logs.length ? logs.map((l) => `[${l.level}] ${l.message}`).join('\n') : t('No agent messages yet.')}
    </pre>
  )
}

export function Diagnostics({ ctx: _ctx, ...text }: ControlProps) {
  const status = useLinkStatus()
  const [open, setOpen] = useState(false)
  const capabilities = Object.entries(status?.capabilities ?? {})
    .filter(([, v]) => v)
    .map(([k]) => k.replaceAll('_', ' '))
  const state = [t(status?.state ?? 'starting'), status?.pid && `pid ${status.pid}`, ...capabilities].filter(Boolean).join(' · ')
  return (
    <div className="pb-1.5">
      <Row {...text} hint={state}>
        <Button aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? t('Hide messages') : t('Show messages')}
        </Button>
      </Row>
      {open && <AgentMessages />}
    </div>
  )
}

/** The log files, and every loaded item and point of interest for `tools/pins`. */
export function ForDevelopers({ ctx, ...text }: ControlProps) {
  const connected = useLinkStatus()?.state === 'connected'
  const [state, setState] = useState<{ busy: boolean; result?: string }>({ busy: false })
  const run = async () => {
    setState({ busy: true })
    try {
      setState({ busy: false, result: t('Saved to {{file}}', { file: await backend.exportWorld() }) })
    } catch (e) {
      setState({ busy: false, result: t('Export failed: {{error}}', { error: String(e) }) })
    }
  }
  return (
    <div className="pb-1.5">
      <Row {...text}>
        <Button onClick={() => void backend.openLogsFolder().catch((e: unknown) => ctx.onError(errorText(e)))}>
          <FolderOpen className="size-4" /> {t('Log files')}
        </Button>
        <Button disabled={!connected || state.busy} onClick={() => void run()}>
          {state.busy ? t('Exporting…') : t('Export world data')}
        </Button>
      </Row>
      {state.result && <p className="text-small break-all text-ink-dim select-text">{state.result}</p>}
    </div>
  )
}
