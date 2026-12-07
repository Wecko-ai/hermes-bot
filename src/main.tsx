import { createRoot } from 'react-dom/client'
import App from './App'
import { applyLanguage } from './i18n'
import { getSettings, subscribeSettings } from './lib/settings'
import './styles.css'

// Load only the active locale before the first render, then fetch the other on language change.
void applyLanguage(getSettings().language).then(() => {
  subscribeSettings(() => { void applyLanguage(getSettings().language) })
  createRoot(document.getElementById('root')!).render(<App />)
})
