import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App.tsx'
import './index.css'
import { startErrorLogging } from './lib/errors'
import { markPlatform } from './lib/platform'
import { watchScreen } from './lib/screen'
import { markTouch } from './lib/touch'
import { blockWindowMenu } from './lib/windowMenu'
import { watchTheme } from './lib/theme/theme'
import { LongPress } from './ui/LongPress'
import { OnScreenKeyboard } from './ui/OnScreenKeyboard'


startErrorLogging()
blockWindowMenu()
markPlatform()
markTouch()
watchTheme()

void watchScreen().then(() =>
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
      <OnScreenKeyboard />
      <LongPress />
    </StrictMode>,
  ),
)
