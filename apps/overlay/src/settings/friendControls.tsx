// Settings about playing together: the connection, and what each friend may do.

import { useMemo, useState } from 'react'
import { t } from '../i18n'
import { searchPeople, usePeople, type Person } from '../lib/party/people'
import { readyPeers, useSyncStore } from '../lib/sync/sync'
import { setTrusted } from '../lib/sync/trust'
import { Button, SearchField, Segmented } from '../ui/controls'
import { Face } from '../ui/people/Face'
import { gameSettings, type TrustedPlayer } from './model'
import type { ControlProps, SettingsContext } from './registry'
import { useSettings } from './store'
import { gameToggle } from './toggles'

/** Who you're connected with, or why nobody is (the map window runs the connection). */
function TogetherStatus({ ctx }: { ctx: SettingsContext }) {
  const session = useSyncStore((s) => s.session)
  const peers = readyPeers({ peers: useSyncStore((s) => s.peers) })
  if (ctx.window !== 'map') return null
  const text = !session
    ? t('Waiting for a multiplayer game')
    : peers.length === 0
      ? t('Nobody else on this server is using Game Maps yet')
      : t('Connected with {{name}}', { name: peers.map((p) => p.name ?? t('a player')).join(', ') })
  return <p className="pb-1.5 text-small text-ink-dim">{text}</p>
}

const PlayTogetherToggle = gameToggle('playTogether')

export function PlayTogether(props: ControlProps) {
  const on = useSettings((s) => gameSettings(s.ui, props.ctx.game?.id).playTogether)
  return (
    <>
      <PlayTogetherToggle {...props} />
      {on && <TogetherStatus ctx={props.ctx} />}
    </>
  )
}

/** More friends than this are searched, and only the first few are listed. */
const MANY = 8
const FEW = 6

/** Someone who isn't in the world right now. */
const away = ({ id, name }: TrustedPlayer): Person => ({ id, name, nth: null, kind: 'player', color: '#8d9c93', way: null, needsHelp: false })

/** Friends with the app and those always accepted, once each: the accepted ones first, then by name. */
function friendsOf(trusted: TrustedPlayer[], here: TrustedPlayer[]): TrustedPlayer[] {
  const byName = (a: TrustedPlayer, b: TrustedPlayer) => a.name.localeCompare(b.name)
  return [...[...trusted].sort(byName), ...here.filter((p) => !trusted.some((other) => other.id === p.id)).sort(byName)]
}

/** For each friend, whether what they ask goes ahead at once. */
export function Friends({ hint }: ControlProps) {
  const trusted = useSettings((s) => s.ui.trustedPlayers)
  const peers = useSyncStore((s) => s.peers)
  const people = usePeople()
  const here = useMemo(() => Object.values(peers).flatMap((p) => (p.playerId ? [{ id: p.playerId, name: p.name ?? t('A player') }] : [])), [peers])
  // Nobody moves or disappears while the page is open: a choice can be taken back where it was made.
  const [listed, setListed] = useState<TrustedPlayer[]>([])
  const added = friendsOf(trusted, here).filter((p) => !listed.some((other) => other.id === p.id))
  if (added.length) setListed([...listed, ...added])
  const [query, setQuery] = useState('')
  const [all, setAll] = useState(false)
  const faceOf = (friend: TrustedPlayer) => people.find((p) => p.peerId && peers[p.peerId]?.playerId === friend.id)
  const found = query.trim() ? searchPeople(listed.map(away), query).map((p) => listed.find((friend) => friend.id === p.id)!) : listed
  const long = listed.length > MANY
  const shown = long && !all && !query.trim() ? found.slice(0, FEW) : found
  return (
    <div className="py-1">
      {long && <SearchField label={t('Find a friend')} value={query} onChange={setQuery} className="mb-1" />}
      {shown.map((friend) => (
        <div key={friend.id} className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 py-1">
          <Face person={faceOf(friend) ?? away(friend)} size={30} />
          <span className="min-w-20 flex-1 truncate text-name font-[540]" title={friend.name}>
            {friend.name}
          </span>
          <Segmented
            label={t('When {{name}} asks', { name: friend.name })}
            value={trusted.some((p) => p.id === friend.id) ? 'accept' : 'ask'}
            options={[
              { id: 'ask', label: 'Ask me' },
              { id: 'accept', label: 'Always accept' },
            ]}
            onChange={(v) => setTrusted(friend, v === 'accept')}
          />
        </div>
      ))}
      {long && !query.trim() && <Button onClick={() => setAll(!all)}>{all ? t('Show fewer') : t('Show all {{count}}', { count: listed.length })}</Button>}
      {!listed.length && <p className="py-1 text-small text-ink-dim">{t('Friends who use Game Maps show up here while you play together.')}</p>}
      {listed.length > 0 && !shown.length && <p className="py-1 text-small text-ink-dim">{t('No friend is called “{{query}}”.', { query: query.trim() })}</p>}
      <p className="pt-1 text-small text-ink-dim">{hint}</p>
    </div>
  )
}
