import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../index.css'
import { Launcher } from './Launcher'
import { startErrorLogging } from '../lib/errors'
import { markPlatform } from '../lib/platform'
import { ErrorBoundary } from '../ui/ErrorBoundary'

startErrorLogging()
markPlatform()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <Launcher />
    </ErrorBoundary>
  </StrictMode>,
)
