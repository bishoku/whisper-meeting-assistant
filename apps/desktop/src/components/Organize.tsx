import { msg, locale } from '../i18n';
import { useState } from 'react';
import { Star, Tag, X, Plus } from 'lucide-react';
import { Meeting } from '../types';
import { useMeetings } from '../hooks/useMeetings';

export function Favorite({
  m,
  h,
}: {
  m: Meeting;
  h: ReturnType<typeof useMeetings>;
}) {
  const title = m.data.favorite
    ? msg('Favorilerden çıkar')
    : msg('Favorilere ekle');
  return (
    <button
      className="star"
      disabled={h.locked}
      title={title}
      aria-label={title}
      aria-pressed={!!m.data.favorite}
      onClick={() => h.favorite(m)}
    >
      <Star fill={m.data.favorite ? 'currentColor' : 'none'} />
    </button>
  );
}
export const keyOf = (s: string) =>
  s.trim().normalize('NFC').replace(/\s+/g, ' ').toLocaleLowerCase('tr-TR');
export function tagsOf(items: Meeting[]) {
  const unique = new Map<string, string>();
  for (const m of items)
    for (const t of m.data.tags || []) unique.set(keyOf(t), t);
  return [...unique.values()].sort((a, b) => a.localeCompare(b, locale()));
}
export function Tags({
  m,
  h,
}: {
  m: Meeting;
  h: ReturnType<typeof useMeetings>;
}) {
  const [editing, toggle] = useState(false);
  const [value, set] = useState('');
  const tags = m.data.tags || [];
  const known = tagsOf(h.items);
  const add = (text: string) => {
    const next = [...tags];
    for (const t of text.split(',')) {
      const name = t.trim().normalize('NFC').replace(/\s+/g, ' ');
      if (name && !next.some((t) => keyOf(t) === keyOf(name)))
        next.push(known.find((t) => keyOf(t) === keyOf(name)) || name);
    }
    if (next.length !== tags.length) void h.edit({ tags: next });
    set('');
    toggle(false);
  };
  return (
    <div className="tags">
      {tags.map((t) => (
        <button
          key={t}
          disabled={h.locked}
          title={t + msg(' etiketini kaldır')}
          onClick={() => h.edit({ tags: tags.filter((tag) => tag !== t) })}
        >
          {t}
          <X size={12} />
        </button>
      ))}
      {!editing ? (
        <button
          className="newtag"
          disabled={h.locked}
          onClick={() => toggle(true)}
        >
          <Tag size={14} />
          {msg('Etiket ekle')}
        </button>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            add(value);
          }}
        >
          <input
            autoFocus
            maxLength={64}
            value={value}
            placeholder={msg('Etiket adı')}
            aria-label={msg('Etiket adı')}
            onChange={(e) => set(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') toggle(false);
            }}
          />
          <button disabled={h.locked || !value.trim()} title={msg('Ekle')}>
            <Plus />
          </button>
          <button
            type="button"
            title={msg('Vazgeç')}
            onClick={() => toggle(false)}
          >
            <X />
          </button>
          {known
            .filter(
              (t) =>
                !tags.some((x) => keyOf(t) === keyOf(x)) &&
                keyOf(t).includes(keyOf(value)),
            )
            .slice(0, 6)
            .map((t) => (
              <button key={t} type="button" onClick={() => add(t)}>
                {t}
              </button>
            ))}
        </form>
      )}
    </div>
  );
}
