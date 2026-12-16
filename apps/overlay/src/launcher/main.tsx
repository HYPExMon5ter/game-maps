import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import { Launcher } from './Launcher'
import { startErrorLogging } from '../lib/errors'
import { markPlatform } from '../lib/platform'
import { markTouch } from '../lib/touch'
import { ErrorBoundary } from '../ui/ErrorBoundary'
import { LongPress } from '../ui/LongPress'

startErrorLogging()
markPlatform()
markTouch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Launcher />
    </ErrorBoundary>
    <LongPress />
  </StrictMode>,
)
