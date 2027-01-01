import { tr } from '../services/memory';
import { msg, locale } from '../i18n';
import { useEffect, useRef, useMemo, useState } from 'react';
import {
  Star,
  Plus,
  Search,
  Settings2,
  ListChecks,
  ListFilter,
  MessagesSquare,
  FileAudio,
  CalendarDays,
} from 'lucide-react';
import { Favorite, keyOf, tagsOf } from './Organize';
import { Meeting } from '../types';
import { useMeetings } from '../hooks/useMeetings';
import {
  hasAudio,
  pending,
  speaker,
  speakers,
  sourceLabel,
} from '../services/meetingStorage';
import { formatMsToShortTime as time } from '../utils/exportTranscript';
export const date = (m: Meeting) =>
  new Date(m.data.createdAt).toLocaleString(locale(), {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
function group(m: Meeting) {
  const d = new Date(m.data.createdAt).toDateString(),
    now = new Date();
  if (d === now.toDateString()) return msg('Bugün');
  now.setDate(now.getDate() - 1);
  return d === now.toDateString() ? msg('Dün') : msg('Daha önce');
}
export function filterMeetings(
  items: Meeting[],
  query: string,
  filter = 'Tümü',
  favorites = false,
  selectedTag = '',
) {
  const q = query.trim().toLocaleLowerCase(locale());
  const matches = (s: string) => s.toLocaleLowerCase(locale()).includes(q);
  return items.flatMap((m) => {
    if (
      (favorites && !m.data.favorite) ||
      (selectedTag && !m.data.tags?.some((t) => keyOf(t) === selectedTag)) ||
      (filter === 'Sesli' && !hasAudio(m)) ||
      (filter === 'Bekleyen' && !pending(m))
    )
      return [];
    const i = q ? m.data.segments.findIndex((s) => matches(s.text)) : -1;
    if (
      i < 0 &&
      !matches(m.data.title) &&
      !m.data.tags?.some(matches) &&
      !speakers(m).some((id) => matches(speaker(m, id)))
    )
      return [];
    return [{ m, i, label: group(m) }];
  });
}
export function Catalog({
  hidden,
  h,
  open,
  choose,
}: {
  hidden: boolean;
  h: ReturnType<typeof useMeetings>;
  open: (mode: 'bulk' | 'settings' | 'all' | 'memory') => void;
  choose: (id: string, i?: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const wasHidden = useRef(false);
  useEffect(() => {
    if (wasHidden.current && !hidden && !h.live)
      list.current
        ?.querySelector<HTMLButtonElement>('.item.active')
        ?.focus({ preventScroll: true });
    wasHidden.current = hidden;
  }, [hidden, h.live]);
  const [query, search] = useState('');
  const [expanded, expand] = useState(false);
  const [filter, set] = useState('Tümü');
  const [favorites, star] = useState(false);
  const [tag, pick] = useState('');
  const tags = tagsOf(h.items);
  const selectedTag = tags.some((t) => keyOf(t) === tag) ? tag : '';
  const results = useMemo(
    () => filterMeetings(h.items, query, filter, favorites, selectedTag),
    [query, filter, h.items, favorites, selectedTag, locale()],
  );
  return (
    <aside hidden={hidden}>
      <div className="brand">
        <img
          src="./whisper.svg"
          alt=""
          width="39"
          height="39"
          draggable={false}
        />
        Whisper
      </div>
      <button
        className="primary"
        disabled={h.locked}
        onClick={() => choose('')}
      >
        <Plus />
        {msg('Yeni toplantı')}
      </button>
      <button
        className="researchAction"
        disabled={h.locked}
        onClick={() => open('memory')}
      >
        <MessagesSquare />
        {tr('Arşivi keşfet', 'Explore archive')}
      </button>
      <div className="catalogSearch">
        <label className="search">
          <Search />
          <input
            type="search"
            aria-label={msg('Toplantılarda ara')}
            placeholder={tr('Listede ara', 'Filter meetings')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button
          title={tr('Filtreler', 'Filters')}
          aria-label={tr('Filtreler', 'Filters')}
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <ListFilter />
        </button>
      </div>
      {expanded && (
        <>
          <div className="filters">
            {(['Tümü', 'Sesli', 'Bekleyen'] as const).map((f) => (
              <button
                key={f}
                aria-pressed={f === filter}
                onClick={() => set(f)}
              >
                {msg(f)}
              </button>
            ))}
          </div>
          <div className="catalogTools">
            <button aria-pressed={favorites} onClick={() => star(!favorites)}>
              <Star size={14} fill={favorites ? 'currentColor' : 'none'} />
              {msg('Favoriler')}
            </button>
            <select
              aria-label={msg('Etikete göre filtrele')}
              value={selectedTag}
              onChange={(e) => pick(e.target.value)}
            >
              <option value="">{msg('Etiketler')}</option>
              {tags.map((t) => (
                <option value={keyOf(t)} key={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      {(favorites || selectedTag || filter !== 'Tümü') && (
        <button
          className="resetFilters"
          onClick={() => {
            set('Tümü');
            star(false);
            pick('');
          }}
        >
          {[
            filter !== 'Tümü' ? msg(filter as 'Sesli' | 'Bekleyen') : '',
            favorites ? msg('Favoriler') : '',
            selectedTag,
          ]
            .filter(Boolean)
            .join(' · ')}{' '}
          ×
        </button>
      )}
      <div ref={list} className="list">
        {results.map(({ m, i, label }, j) => {
          const seg = m.data.segments[i];
          return (
            <div key={m.id}>
              {results[j - 1]?.label !== label && <h4>{label}</h4>}
              <div className="record">
                <Favorite m={m} h={h} />
                <button
                  disabled={h.locked}
                  className={'item ' + (h.current?.id === m.id ? 'active' : '')}
                  onClick={() => choose(m.id, i)}
                >
                  <b>{m.data.title}</b>
                  <small>
                    {date(m)} · {time(m.data.durationMs)}
                  </small>
                  <small>
                    {hasAudio(m) && <FileAudio />}
                    {sourceLabel(m.data)} ·{' '}
                    {m.data.language === 'en' ? 'EN' : 'TR'}
                  </small>
                  {!!m.data.tags?.length && (
                    <small className="tagline">{m.data.tags.join(' · ')}</small>
                  )}
                  {seg && (
                    <span className="snippet">
                      {time(seg.start_ms)} · {seg.text}
                    </span>
                  )}
                  {(pending(m) ||
                    m.interrupted ||
                    m.missing ||
                    m.deletionPending) && (
                    <em>
                      {m.deletionPending
                        ? msg('Silme yarım kaldı')
                        : m.missing
                          ? msg('Ses bulunamadı')
                          : m.interrupted
                            ? msg('Kesintiye uğradı')
                            : msg('Yazıya dökülecek')}
                    </em>
                  )}
                </button>
              </div>
            </div>
          );
        })}
        {!results.length && (
          <div className="empty">
            <CalendarDays size={26} />
            <b>
              {h.items.length
                ? msg('Sonuç bulunamadı')
                : msg('Henüz toplantı yok')}
            </b>
            {!h.items.length && (
              <small>{msg('Yeni toplantıların burada görünecek.')}</small>
            )}
          </div>
        )}
      </div>
      <footer>
        <button disabled={h.locked} onClick={() => open('settings')}>
          <Settings2 />
          {msg('Ayarlar')}
        </button>
        <button
          disabled={h.locked || !h.items.length}
          title={tr('Toplu işlemler', 'Bulk actions')}
          aria-label={tr('Toplu işlemler', 'Bulk actions')}
          onClick={() => open('bulk')}
        >
          <ListChecks />
        </button>
      </footer>
    </aside>
  );
}
