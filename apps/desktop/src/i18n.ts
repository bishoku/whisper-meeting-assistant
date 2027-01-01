import { en } from './en';
export type Language = 'tr' | 'en';
export type Preference = Language | 'app' | 'meeting';
export function preference(key: string): Preference {
  const v =
    typeof localStorage === 'undefined'
      ? null
      : localStorage.getItem('language.' + key);
  return v === 'tr' || v === 'en' || v === 'meeting' ? v : 'app';
}
let current: Language = preference('ui') === 'en' ? 'en' : 'tr';
export function appLanguage() {
  return current;
}
export function setAppLanguage(value: Language) {
  localStorage.setItem('language.ui', value);
  current = value;
}
export function locale() {
  return appLanguage() === 'en' ? 'en-US' : 'tr-TR';
}
export function meetingDefault(): Language {
  const value = preference('speech');
  return value === 'en' || value === 'tr' ? value : appLanguage();
}
export function msg(key: keyof typeof en): string {
  return appLanguage() === 'en' ? en[key] : key;
}

// Only translate recognized backend errors. Never translate model responses or meeting content.
export function errorMessage(reason: unknown) {
  const text = reason instanceof Error ? reason.message : String(reason);
  if (appLanguage() === 'tr') return text;
  const timeout = text.match(/^Sağlayıcı (\d+) saniye içinde/);
  if (timeout)
    return msg(
      'Sağlayıcı {timeout} saniye içinde yanıtı tamamlayamadı. Düşünme modunu ve zaman aşımını kontrol et.',
    ).replace('{timeout}', timeout[1]);
  return Object.hasOwnProperty.call(en, text)
    ? msg(text as keyof typeof en)
    : text;
}
