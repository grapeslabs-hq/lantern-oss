// Lantern's one translations instance: lib/i18n-server.js over public/ui/i18n.js (the core, which the browser loads too)
// and locales/<code>.json. app.js, views.js and mail.js import what they use from here.
import * as core from '../public/ui/i18n.js'
import { createI18n } from './lib/i18n-server.js'

export const i18n = createI18n({ core, locales: new URL('../locales/', import.meta.url) })
export const { t, withLanguage, currentLanguage, translatorFor, requestLanguage, addressLanguage, landingPath, dirOf } = i18n
export const CODES = i18n.codes
export const SOURCE = i18n.source
export const { matchLanguage, cookieLanguage } = core
