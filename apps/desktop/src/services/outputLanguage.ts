import { appLanguage, preference, type Language } from '../i18n';
export type Target = 'notes' | 'live';
export function outputLanguage(target: Target, speech: Language = 'tr') {
  const selected = preference(target);
  const lang =
    selected === 'app'
      ? appLanguage()
      : selected === 'meeting'
        ? speech
        : selected;
  return lang === 'en' ? 'English' : 'Turkish';
}
