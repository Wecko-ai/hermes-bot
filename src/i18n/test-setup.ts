import { i18n, loadLanguage } from './index'

await Promise.all([loadLanguage('en'), loadLanguage('fr')])
await i18n.changeLanguage('fr')
