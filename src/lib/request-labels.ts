import { i18n } from '../i18n'

// Getters: the label follows the interface language each time it is read.
export const CHOICE_LABELS: Record<string, string> = {
  get once() { return i18n.t('serverRequest.choices.once') },
  get session() { return i18n.t('serverRequest.choices.session') },
  get always() { return i18n.t('serverRequest.choices.always') },
  get deny() { return i18n.t('serverRequest.choices.deny') },
}
