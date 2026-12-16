import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { startErrorLogging } from './lib/errors'
import { markPlatform } from './lib/platform'
import { markTouch } from './lib/touch'
import { blockWindowMenu } from './lib/windowMenu'
import { LongPress } from './ui/LongPress'

startErrorLogging()
blockWindowMenu()
markPlatform()
markTouch()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
    <LongPress />
  </StrictMode>,
)
