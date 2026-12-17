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
