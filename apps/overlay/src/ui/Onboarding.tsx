// One-time messages: how the player wants the map to work, whether to share usage
// counts, what the dark parts of the map are, and a request to star the project.

import { useEffect, useState } from 'react'
import { t } from '../i18n'
import { CHOOSE_LANGUAGE, LANGUAGE_IDS, LANGUAGES } from '../i18n/languages'
import { Map as MapIcon, Star } from 'lucide-react'
import { backend } from '../lib/backend'
import { logUiError } from '../lib/errors'
import { PLAY_STYLES, withPlayStyle, type PlayStyle } from '../lib/playStyle'
import { useStarPrompt } from '../lib/starPrompt'
import { finishOnboarding, useSettings } from '../settings/store'
import { Button, CloseButton } from './controls'

function choose(style: PlayStyle) {
  useSettings.setState((s) => ({ ui: withPlayStyle(s.ui, style) }))
}

function LanguageChoice() {
  const setUi = useSettings((s) => s.setUi)
  const [step, setStep] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const interval = window.setInterval(() => setStep((n) => (n + 1) % LANGUAGE_IDS.length), 3000)
    return () => window.clearInterval(interval)
  }, [])
  const language = LANGUAGE_IDS[step] ?? 'en'
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-shade p-4" role="dialog" aria-modal="true" aria-labelledby="language-title">
      <div className="glass surface-in max-h-full w-full max-w-xs overflow-y-auto rounded-panel p-5">
        <h2 id="language-title" lang={language} className="mb-3 text-center font-display text-heading leading-tight font-semibold">
          {CHOOSE_LANGUAGE[language]}
        </h2>
        <div className="grid gap-1.5">
          {LANGUAGE_IDS.map((id) => (
            <button key={id} lang={id} className="min-h-10 cursor-pointer rounded-control bg-well px-3 py-2 text-name font-semibold transition-colors hover:bg-well-strong touch:min-h-12" onClick={() => setUi({ language: id })}>
              {LANGUAGES[id]}
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/** First run: how the map should work, before the player has seen it. */
export function Welcome() {
  const language = useSettings((s) => s.ui.language)
  const welcomed = useSettings((s) => s.ui.onboarding.welcomed)
  // Settings are still loading until the games are known.
  const loaded = useSettings((s) => s.games.length > 0)
  if (!loaded) return null
  if (language === null) return <LanguageChoice />
  if (welcomed) return null
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-shade p-4" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
      <div className="glass surface-in max-h-full w-full max-w-md overflow-y-auto rounded-panel p-5">
        <h2 id="welcome-title" className="font-display text-heading leading-tight font-semibold">
          {t('How do you want to play?')}
        </h2>
        <p className="mt-1.5 text-body text-ink-dim">{t('This sets up the map for you. You can change it any time in Settings.')}</p>
        <div className="mt-3.5 grid gap-2">
          {PLAY_STYLES.map((style) => (
            <button key={style.id} className="cursor-pointer rounded-popover bg-well px-3.5 py-3 text-left transition-colors hover:bg-well-strong" onClick={() => choose(style)}>
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-name font-semibold">
                {t(style.title)}
                {style.recommended && <span className="rounded-md bg-live-wash px-1.5 py-px text-small font-semibold text-live">{t('Recommended')}</span>}
              </span>
              <span className="mt-0.5 block text-body text-ink-dim">{t(style.text)}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

/**
 * Asks whether to share usage counts; nothing is sent until the player answers. Comes
 * after Welcome, and also reaches players from before the app had analytics.
 */
export function AnalyticsChoice() {
  const shown = useSettings((s) => s.ui.language !== null && s.ui.onboarding.welcomed && s.app?.analytics === null)
  const setApp = useSettings((s) => s.setApp)
  if (!shown) return null
  const answer = (share: boolean) => {
    void backend
      .setAnalytics(share)
      .then(setApp)
      .catch((e: unknown) => logUiError(`could not save the analytics choice: ${String(e)}`))
  }
  const open = (page: Promise<void>) => {
    void page.catch((e: unknown) => logUiError(`could not open the page: ${String(e)}`))
  }
  const link = 'cursor-pointer rounded-sm font-semibold text-ink underline decoration-line-strong underline-offset-3 hover:decoration-ink touch:py-2'
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-shade p-4" role="dialog" aria-modal="true" aria-labelledby="analytics-title">
      <div className="glass surface-in max-h-full w-full max-w-md overflow-y-auto rounded-panel p-5">
        <h2 id="analytics-title" className="font-display text-heading leading-tight font-semibold">
          {t('Share anonymous usage counts?')}
        </h2>
        <p className="mt-1.5 text-body leading-snug text-ink-dim">
          {t('Game Maps can send PostHog which games you play, for how long, which features you use and what went wrong, with a random ID. It never sends your name, location, pins or worlds.')}
        </p>
        <p className="mt-2 text-body leading-snug text-ink-dim">
          {t('Nothing is sent unless you choose Share. You can change this any time in Settings.')}
        </p>
        <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-body">
          <button className={link} onClick={() => open(backend.openPosthogPage())}>
            {t('About PostHog')}
          </button>
          <button className={link} onClick={() => open(backend.openPrivacyPage())}>
            {t('See everything it sends')}
          </button>
        </p>
        <div className="mt-3.5 grid grid-cols-2 gap-2">
          <Button onClick={() => answer(false)}>{t('Don\'t share')}</Button>
          <Button onClick={() => answer(true)}>{t('Share')}</Button>
        </div>
      </div>
    </div>
  )
}

/** The first time the map opens under fog: dark doesn't mean broken. */
export function FogTip() {
  const shown = useSettings((s) => s.ui.fogOfWar && !s.ui.onboarding.fogTip)
  const setUi = useSettings((s) => s.setUi)
  if (!shown) return null
  return (
    <div data-area="notice" className="glass surface-in pointer-events-auto absolute left-1/2 top-16 z-20 w-[380px] max-w-[90%] -translate-x-1/2 rounded-card p-3.5">
      <p className="flex gap-2.5 text-body leading-snug">
        <MapIcon className="mt-0.5 size-4 shrink-0" />
        <span>
          <span className="font-semibold">{t('Clouds hide what you haven\'t explored.')}</span> {t('They clear as you play. You can turn this off under Settings, Map.')}
        </span>
      </p>
      <div className="mt-2.5 flex justify-end gap-2">
        <Button
          onClick={() => {
            setUi({ fogOfWar: false })
            finishOnboarding('fogTip')
          }}
        >
          {t('Show the whole map')}
        </Button>
        <Button tone="primary" onClick={() => finishOnboarding('fogTip')}>
          {t('Got it')}
        </Button>
      </div>
    </div>
  )
}

/** Asks once for a star on GitHub. */
export function StarPrompt({ gameRunning, className }: { gameRunning: boolean; className: string }) {
  const shown = useStarPrompt(gameRunning)
  if (!shown) return null
  const star = () => {
    finishOnboarding('star')
    void backend.openProjectPage().catch((e: unknown) => logUiError(`could not open the project page: ${String(e)}`))
  }
  return (
    <div className={`glass surface-in pointer-events-auto flex w-[360px] max-w-[calc(100%-24px)] items-center gap-2.5 rounded-card py-2.5 pr-2 pl-3.5 ${className}`}>
      <p className="min-w-0 flex-1 text-small leading-snug text-ink-dim">
        <span className="font-semibold text-ink">{t('Game Maps is free.')}</span> {t('A star on GitHub costs nothing and really helps me out.')}
      </p>
      <Button tone="primary" className="shrink-0" onClick={star}>
        <Star className="size-4" /> {t('Star')}
      </Button>
      <CloseButton label={t('Not now')} onClick={() => finishOnboarding('star')} />
    </div>
  )
}
