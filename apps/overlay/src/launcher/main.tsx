import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import { Launcher } from './Launcher'
import { startErrorLogging } from '../lib/errors'
import { markPlatform } from '../lib/platform'
import { watchScreen } from '../lib/screen'
import { markTouch } from '../lib/touch'
import { watchTheme } from '../lib/theme/theme'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { LongPress } from '../ui/LongPress'
import { OnScreenKeyboard } from '../ui/OnScreenKeyboard'

// In a browser, without the app around it: a made-up game (see docs/development.md).
if (import.meta.env.DEV && !('__TAURI_INTERNALS__' in window)) await (await import('../dev/fixture')).startFixture()

startErrorLogging()
markPlatform()
markTouch()
watchTheme()

void watchScreen().then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <Launcher />
      </ErrorBoundary>
      <OnScreenKeyboard />
      <LongPress />
    </StrictMode>,
  ),
)
