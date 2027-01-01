import { useState } from 'react';
import { msg, preference, type Language, type Preference } from '../i18n';
import type { Target } from '../services/outputLanguage';

export function Languages() {
  return (
    <>
      <option value="tr" lang="tr">
        Türkçe
      </option>
      <option value="en" lang="en">
        English
      </option>
    </>
  );
}
export function SpeechLanguage({
  value,
  change,
}: {
  value: Language;
  change: (v: Language) => void;
}) {
  return (
    <label>
      {msg('Toplantı dili')}
      <select
        value={value}
        onChange={(e) => change(e.target.value as Language)}
      >
        <Languages />
      </select>
    </label>
  );
}
export function OutputLanguage({ target }: { target: Target | 'speech' }) {
  const [value, set] = useState(() => preference(target));
  return (
    <label>
      {target === 'speech'
        ? msg('Varsayılan toplantı dili')
        : (target === 'notes'
            ? msg('Toplantı özeti')
            : msg('Canlı asistan ve arşiv sohbeti')) +
          ' ' +
          msg('· Çıktı dili')}
      <select
        value={value}
        onChange={(e) => {
          localStorage.setItem('language.' + target, e.target.value);
          set(e.target.value as Preference);
        }}
      >
        <option value="app">{msg('Uygulama dilini kullan')}</option>
        {target !== 'speech' && (
          <option value="meeting">{msg('Toplantı dilini kullan')}</option>
        )}
        <Languages />
      </select>
      <small>{msg('Dil seçimi anında kaydedilir.')}</small>
    </label>
  );
}
