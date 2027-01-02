import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AppProviders } from './AppProviders.tsx'

// A deploy replaces the hashed chunks, so a tab opened before it can ask for one that
// is gone. Reload once to pick up the new build; if it still fails, let the error show.
const RELOADED_AT = 'chunk-reload-at'
window.addEventListener('vite:preloadError', (event) => {
  try {
    if (Date.now() - Number(sessionStorage.getItem(RELOADED_AT) ?? 0) < 30_000) return
    sessionStorage.setItem(RELOADED_AT, String(Date.now()))
  } catch {
    return // no storage to guard against a reload loop
  }
  event.preventDefault()
  window.location.reload()
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
)
