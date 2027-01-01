import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { tr } from '../services/memory';
import { msg, locale, errorMessage } from '../i18n';
import { hasAudio, pending, save } from '../services/meetingStorage';
import { keyOf } from './Organize';
import type { useMeetings } from '../hooks/useMeetings';
import type { Meeting } from '../types';
type Archive = ReturnType<typeof useMeetings>;
const size = (bytes: number) =>
  (bytes / 1048576).toLocaleString(locale(), { maximumFractionDigits: 1 }) +
  ' MB';
type Backup = { id: string; created: number; bytes: number };
export function Backups({ h }: { h: Archive }) {
  const [rows, set] = useState<Backup[]>([]);
  const [selected, choose] = useState('');
  const [message, show] = useState('');
  const locked = h.locked || !!h.assistant.saving.length;
  async function refresh() {
    set(await invoke<Backup[]>('meeting_backup', { action: 'list' }));
  }
  useEffect(() => {
    refresh().catch((e) => show(errorMessage(e)));
  }, []);
  function perform(action: 'restore' | 'create') {
    void h.task(tr('Arşiv işleniyor…', 'Processing archive…'), async () => {
      show('');
      try {
        const result = await invoke('meeting_backup', {
          action,
          id: selected || null,
        });
        if (action === 'restore') await h.refresh();
        await refresh();
        choose('');
        show(
          action === 'create'
            ? tr('Yedek oluşturuldu.', 'Backup created.')
            : tr('Geri yüklenen toplantı sayısı', 'Meetings restored') +
                ' · ' +
                result,
        );
      } catch (e) {
        show(errorMessage(e));
      }
    });
  }
  return (
    <section className="backupBox">
      <strong>{tr('Yerel yedekler', 'Local backups')}</strong>
      <p>
        {tr(
          'Yedekler bu Mac’te şifresiz saklanır. Toplantılar, sesler, notlar, analizler ve toplantı sohbetleri dahildir. API anahtarları, ses profilleri ve arşiv sohbetleri dahil değildir.',
          'Unencrypted on this Mac. Includes meetings, audio, notes, analyses and meeting chats. Excludes API keys, voice profiles and archive chats.',
        )}
      </p>
      <p>
        {tr(
          'Arşivden silinen veriler yedeklerde kalır. Yedekleri Finder’da taşıyabilir veya silebilirsin.',
          'Deleted items remain in backups. Move or remove backups in Finder.',
        )}
      </p>
      <div className="row">
        <button
          disabled={locked || !h.items.length}
          onClick={() => perform('create')}
        >
          {tr('Yedek oluştur', 'Create backup')}
        </button>
        <button
          onClick={() =>
            invoke('meeting_backup', { action: 'show' }).catch((e) =>
              show(errorMessage(e)),
            )
          }
        >
          {tr('Finder’da göster', 'Show in Finder')}
        </button>
      </div>
      {!!rows.length && (
        <select
          disabled={locked}
          aria-label={tr('Yedek seç', 'Select backup')}
          value={selected}
          onChange={(e) => choose(e.target.value)}
        >
          <option value="">
            {tr('Geri yüklemek için yedek seç', 'Select a backup to restore')}
          </option>
          {rows.map((row) => (
            <option key={row.id} value={row.id}>
              {new Date(row.created * 1000).toLocaleString(locale())} ·{' '}
              {size(row.bytes)}
            </option>
          ))}
        </select>
      )}
      {selected && (
        <>
          <p>
            {tr(
              'Yalnızca eksik toplantılar eklenecek. Mevcut kayıtlarda yapılan değişiklikler ve ses silme işlemleri korunur.',
              'Only missing meetings will be added. Edits and audio deletions on existing meetings are preserved.',
            )}
          </p>
          <button disabled={locked} onClick={() => perform('restore')}>
            {tr('Eksik toplantıları geri yükle', 'Restore missing meetings')}
          </button>
        </>
      )}
      <small role="status">{h.busy || message}</small>
    </section>
  );
}

export function Bulk({ h }: { h: Archive }) {
  const [ids, set] = useState<string[]>([]);
  const [tag, change] = useState('');
  const [q, search] = useState('');
  const [confirm, ask] = useState(false);
  const rows = h.items
    .filter(
      (m) =>
        !m.deletionPending &&
        m.data.title
          .toLocaleLowerCase(locale())
          .includes(q.toLocaleLowerCase(locale())),
    )
    .sort((a, b) => b.bytes - a.bytes);
  const chosen = rows.filter((m) => ids.includes(m.id));
  const audio = chosen.filter((m) => hasAudio(m) && !pending(m));
  const [status, report] = useState('');
  const name = tag.trim().replace(/\s+/g, ' ');
  function toggle(m: Meeting) {
    set(
      ids.includes(m.id) ? ids.filter((id) => id !== m.id) : ids.concat(m.id),
    );
  }
  function apply() {
    void h.task(msg('Kaydediliyor…'), async () => {
      let n = 0;
      try {
        for (const m of chosen) {
          const tags = m.data.tags || [];
          if (tags.some((t) => keyOf(t) === keyOf(name))) continue;
          await save({ ...m, data: { ...m.data, tags: [...tags, name] } });
          n++;
        }
        report(tr('Etiketlenen toplantı', 'Tagged meetings') + ' · ' + n);
        change('');
      } catch (e) {
        report(errorMessage(e));
      } finally {
        await h.refresh();
      }
    });
  }
  return (
    <>
      <h2>{tr('Toplu işlemler', 'Bulk actions')}</h2>
      {confirm ? (
        <>
          <strong>
            {tr(
              'Yalnızca ses dosyaları silinsin mi?',
              'Delete audio files only?',
            )}
          </strong>
          <p>
            {audio.length} · {size(audio.reduce((n, m) => n + m.bytes, 0))}
          </p>
          <p>
            {tr(
              'Metinler ve notlar korunur. Ses oynatma ve yeniden transkripsiyon kullanılamaz. Bu işlem geri alınamaz.',
              'Transcripts and notes are kept. Playback and retranscription become unavailable. This cannot be undone.',
            )}
          </p>
          <div className="row">
            <button disabled={h.locked} onClick={() => ask(false)}>
              {msg('Vazgeç')}
            </button>
            <button
              className="danger"
              disabled={!audio.length || h.locked}
              onClick={async () => {
                await h.remove(audio, true);
                set([]);
                ask(false);
                report('');
              }}
            >
              {tr('Sesleri sil', 'Delete audio')}
            </button>
          </div>
        </>
      ) : (
        <>
          <input
            disabled={h.locked}
            type="search"
            placeholder={tr('Başlıkta ara', 'Filter titles')}
            value={q}
            onChange={(e) => {
              search(e.target.value);
              set([]);
            }}
          />
          <label>
            <input
              type="checkbox"
              disabled={h.locked || !rows.length}
              checked={!!rows.length && chosen.length === rows.length}
              onChange={(e) =>
                set(e.target.checked ? rows.map((m) => m.id) : [])
              }
            />
            {tr('Listelenenleri seç', 'Select visible')} · {chosen.length}/
            {rows.length}
          </label>
          <div className="bulkList">
            {rows.map((m) => (
              <label key={m.id}>
                <input
                  type="checkbox"
                  disabled={h.locked}
                  checked={ids.includes(m.id)}
                  onChange={() => toggle(m)}
                />
                <span>
                  {m.data.title}
                  <small>
                    {new Date(m.data.createdAt).toLocaleString(locale())}
                  </small>
                </span>
                <small>{hasAudio(m) ? size(m.bytes) : '—'}</small>
              </label>
            ))}
          </div>
          <div className="row">
            <input
              maxLength={48}
              disabled={h.locked}
              placeholder={tr('Yeni etiket', 'New tag')}
              value={tag}
              onChange={(e) => change(e.target.value)}
            />
            <button
              disabled={h.locked || !chosen.length || !name}
              onClick={apply}
            >
              {tr('Etiketi ekle', 'Add tag')}
            </button>
          </div>
          {chosen.some(pending) && (
            <small>
              {tr(
                'Kurtarma bekleyen veya metni eksik olabilecek sesler toplu silmeden korunur.',
                'Audio pending recovery or with potentially incomplete transcripts is excluded from bulk deletion.',
              )}
            </small>
          )}
          <button
            className="red"
            disabled={!audio.length || h.locked}
            onClick={() => ask(true)}
          >
            {tr('Yalnızca sesleri sil', 'Delete audio only')} · {audio.length} ·{' '}
            {size(audio.reduce((n, m) => n + m.bytes, 0))}
          </button>
        </>
      )}
      <small role="status">{h.busy || h.error || status || h.notice}</small>
    </>
  );
}
