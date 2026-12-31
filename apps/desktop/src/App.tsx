import { useEffect, useRef, useState } from 'react';
import {
  Play,
  Check,
  ChevronDown,
  Download,
  Pencil,
  Square,
  Trash2,
  X,
  RefreshCw,
  FileText,
  AudioLines,
  NotebookText,
} from 'lucide-react';
import { useMeetings } from './hooks/useMeetings';
import { useTauriWhisper } from './hooks/useTauriWhisper';
import { Player, PlayerHandle } from './components/Player';
import { Favorite, Tags } from './components/Organize';
import { Catalog, date } from './components/Catalog';
import { NoteSettings, MeetingNotes } from './components/Notes';
import { Setup, Settings } from './components/Setup';
import {
  speaker,
  speakers,
  hasAudio,
  pending,
} from './services/meetingStorage';
import {
  formatMsToShortTime as time,
  exportToTxt,
  exportToMarkdown,
  exportToJson,
  exportToSrt,
  copyToClipboard,
  downloadFile,
} from './utils/exportTranscript';

type Mode =
  | 'all'
  | 'audio'
  | 'delete'
  | 'title'
  | 'speaker'
  | 'settings'
  | 'llm'
  | 'notes'
  | 'export'
  | 'retry'
  | '';
const formats = {
  txt: exportToTxt,
  md: exportToMarkdown,
  srt: exportToSrt,
  json: exportToJson,
};
const size = (bytes: number) =>
  (bytes / 1048576).toLocaleString('tr-TR', { maximumFractionDigits: 2 }) +
  ' MB';
export default function App() {
  const h = useMeetings(),
    c = useTauriWhisper();
  const [mode, open] = useState<Mode>('');
  const [value, set] = useState('');
  const [id, who] = useState('');
  const [merge, into] = useState('');
  const [format, choose] = useState<keyof typeof formats>('txt');
  const [jump, go] = useState({ index: -1 });
  const player = useRef<PlayerHandle>(null);
  const [active, highlight] = useState(-1);
  const box = useRef<HTMLDialogElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const m = h.current,
    d = m?.data;
  const playable =
    m &&
    hasAudio(m) &&
    !h.live &&
    !m.deletionPending &&
    h.busy !== 'Siliniyor…';
  const people = m ? speakers(m) : [];
  const rows = mode === 'all' ? h.items : m ? [m] : [];
  const close = () => open('');
  const editSpeaker = (key: string) => {
    who(key);
    set(m!.data.names[key] || '');
    into('');
    open('speaker');
  };
  useEffect(() => {
    if (mode) {
      box.current?.showModal();
      box.current?.scrollTo(0, 0);
    } else box.current?.close();
  }, [mode]);
  useEffect(() => {
    if (h.live && follow.current && feed.current)
      feed.current.scrollTop = feed.current.scrollHeight;
  }, [d?.segments, h.partial, h.live]);
  useEffect(() => {
    if (jump.index >= 0)
      document
        .getElementById('line-' + jump.index)
        ?.scrollIntoView({ block: 'center' });
    else if (feed.current) feed.current.scrollTop = 0;
    follow.current = true;
  }, [jump, m?.id]);
  useEffect(() => {
    if (h.locked || m || mode || c.audioSource === 'mic') return;
    void c.refreshCapturableApps();
    const f = () => {
      void c.refreshCapturableApps();
    };
    window.addEventListener('focus', f);
    return () => window.removeEventListener('focus', f);
  }, [h.locked, m, mode, c.audioSource, c.refreshCapturableApps]);
  const output = () =>
    formats[format]({
      ...d!,
      dateStr:
        format === 'json'
          ? d!.createdAt
          : new Date(d!.createdAt).toLocaleString('tr-TR'),
      getSpeakerDisplayName: (key) => speaker(m!, key),
    });
  return (
    <>
      <Catalog
        h={h}
        open={open}
        choose={(key, index = -1) => {
          h.select(key);
          go({ index });
          h.setNotice('');
        }}
      />
      <main>
        <header>
          <span>
            {h.live
              ? 'Canlı transkript'
              : m
                ? 'Toplantı ayrıntıları'
                : new Date().toLocaleDateString('tr-TR', {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
          </span>
          {h.live ? (
            <button className="danger" disabled={!!h.busy} onClick={h.stop}>
              <Square fill="currentColor" />
              {time(d!.durationMs)} · Bitir
            </button>
          ) : (
            <button
              className={'status ' + (c.isModelLoaded ? 'ok' : '')}
              disabled={h.locked}
              onClick={() => open('settings')}
            >
              <i />
              {c.isModelLoaded
                ? 'Model hazır · Ayarlar'
                : c.isLoading
                  ? 'Hazırlanıyor…'
                  : 'Ayarları aç'}
              <ChevronDown />
            </button>
          )}
        </header>
        {h.busy && (
          <div className="message">
            {h.busy}
            {h.busy === 'Yazıya dökülüyor' && ' %' + h.progress}
          </div>
        )}
        {(h.error || h.notice) && (
          <div
            role="status"
            className={'message ' + (h.error ? 'warning' : '')}
          >
            {[h.notice, h.error].join(' ')}
            {h.unsaved ? (
              <button onClick={h.retry} disabled={!!h.busy}>
                Tekrar kaydet
              </button>
            ) : (
              <button
                aria-label="Kapat"
                onClick={() => {
                  h.setNotice('');
                  h.setError('');
                }}
              >
                <X />
              </button>
            )}
          </div>
        )}
        {m && d ? (
          <article>
            <div className="summary">
              <div className="row">
                <h1>{d.title}</h1>
                <button
                  title="Adı değiştir"
                  disabled={!!h.busy || h.unsaved}
                  onClick={() => {
                    set(d.title);
                    open('title');
                  }}
                >
                  <Pencil />
                </button>
                {!h.live && <Favorite m={m} h={h} />}
              </div>
              <p>
                {date(m)} · {time(d.durationMs)} · {d.sourceName} ·{' '}
                {m.wavPath && !m.missing
                  ? h.live
                    ? 'Ses saklanıyor'
                    : size(m.bytes) + ' ses'
                  : 'Yalnızca metin'}
              </p>
              {!h.live && <Tags key={m.id} m={m} h={h} />}
              {(m.interrupted || d.issue || m.missing || m.deletionPending) && (
                <div className="message warning">
                  {m.interrupted && 'Toplantı kesintiye uğradı. '}
                  {d.issue} {m.missing && 'Ses dosyası bulunamadı.'}
                  {m.deletionPending && 'Silme tamamlanamadı. Tekrar dene.'}
                </div>
              )}
              {!h.live && (
                <div className="row actions">
                  {(d.notes || (!!d.segments.length && !m.interrupted)) && (
                    <button
                      className="noteAction"
                      disabled={h.locked || m.deletionPending}
                      onClick={() => open('notes')}
                    >
                      <NotebookText />
                      {d.notes ? 'Toplantı notları' : 'Toplantıyı özetle'}
                    </button>
                  )}
                  <button
                    disabled={!d.segments.length}
                    onClick={() => open('export')}
                  >
                    <Download />
                    Dışa aktar
                  </button>
                  {hasAudio(m) && (
                    <button
                      disabled={h.locked || !c.isModelLoaded}
                      onClick={() =>
                        d.segments.length ? open('retry') : h.transcribe(m)
                      }
                    >
                      <RefreshCw />
                      {d.segments.length ? 'Yeniden yazıya dök' : 'Yazıya dök'}
                    </button>
                  )}
                  {m.wavPath && (
                    <button disabled={h.locked} onClick={() => open('audio')}>
                      Sesi sil
                    </button>
                  )}
                  <button
                    disabled={h.locked}
                    className="red"
                    onClick={() => open('delete')}
                  >
                    <Trash2 />
                    Sil
                  </button>
                </div>
              )}
              {!!people.length && (
                <div className="row people">
                  {people.map((key, i) => (
                    <button
                      key={key}
                      disabled={!!h.busy || h.unsaved}
                      className={'color' + (i % 5)}
                      onClick={() => editSpeaker(key)}
                    >
                      {speaker(m, key)}
                      <Pencil size={12} />
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div
              className="feed"
              ref={feed}
              onScroll={(e) => {
                const el = e.currentTarget;
                follow.current =
                  el.scrollHeight - el.scrollTop - el.clientHeight < 80;
              }}
            >
              {!d.segments.length && !h.partial && (
                <div className="empty">
                  {h.live ? <AudioLines size={36} /> : <FileText size={36} />}
                  <b>
                    {h.live
                      ? 'Konuşma bekleniyor…'
                      : hasAudio(m)
                        ? 'Bu kayıt henüz yazıya dökülmedi.'
                        : 'Konuşma metni yok.'}
                  </b>
                </div>
              )}
              {d.segments.map((s, i) => (
                <div
                  id={'line-' + i}
                  className={
                    'line ' +
                    (i === active ? 'playing' : i === jump.index ? 'match' : '')
                  }
                  key={i}
                >
                  {playable ? (
                    <button
                      className="timestamp"
                      aria-label={time(s.start_ms) + ' konumundan dinle'}
                      onClick={() => player.current?.seek(s.start_ms)}
                    >
                      <Play size={12} fill="currentColor" />
                      {time(s.start_ms)}
                    </button>
                  ) : (
                    <time>{time(s.start_ms)}</time>
                  )}
                  <div>
                    <button
                      disabled={!!h.busy || h.unsaved}
                      className={'color' + (people.indexOf(s.speaker_id) % 5)}
                      onClick={() => editSpeaker(s.speaker_id)}
                    >
                      {speaker(m, s.speaker_id)}
                    </button>
                    <p>{s.text}</p>
                  </div>
                </div>
              ))}
              {h.partial && <p className="partial">{h.partial}</p>}
            </div>
            {playable && (
              <Player
                key={m.id}
                ref={player}
                meeting={m}
                onPosition={(ms) => {
                  const next =
                    ms < 0
                      ? -1
                      : d.segments.findIndex(
                          (s) => s.start_ms <= ms && ms < s.end_ms,
                        );
                  highlight(next);
                }}
              />
            )}
          </article>
        ) : (
          <div className="scroll">
            <Setup c={c} h={h} settings={() => open('settings')} />
          </div>
        )}
      </main>
      <dialog
        className={
          ['settings', 'llm', 'notes'].includes(mode) ? 'notesDialog' : ''
        }
        ref={box}
        onCancel={close}
      >
        <button className="x" onClick={close} aria-label="Kapat">
          <X />
        </button>
        {(mode === 'settings' || mode === 'llm') && (
          <>
            <h2>Ayarlar</h2>
            <div className="row noteTabs">
              <button
                aria-pressed={mode === 'settings'}
                onClick={() => open('settings')}
              >
                Transkript
              </button>
              <button aria-pressed={mode === 'llm'} onClick={() => open('llm')}>
                Toplantı notları
              </button>
            </div>
          </>
        )}
        {mode === 'llm' && (
          <NoteSettings
            back={
              m && d?.segments.length && !m.interrupted
                ? () => open('notes')
                : undefined
            }
          />
        )}
        {mode === 'notes' && m && (
          <MeetingNotes
            key={m.id}
            meeting={m}
            save={h.saveNotes}
            configure={() => open('llm')}
          />
        )}
        {mode === 'settings' && <Settings c={c} close={close} />}
        {(mode === 'all' || mode === 'audio' || mode === 'delete') && (
          <>
            <h2>
              {mode === 'all'
                ? 'Tüm arşivi temizle?'
                : mode === 'audio'
                  ? 'Yalnızca sesi sil?'
                  : 'Toplantıyı sil?'}
            </h2>
            <p>
              {mode === 'all'
                ? 'Filtrelerden bağımsız olarak tüm arşiv silinecek. ' +
                  rows.length +
                  ' toplantı, ' +
                  rows.filter((r) => r.wavPath && !r.missing).length +
                  ' ses dosyası ve ' +
                  rows.filter(pending).length +
                  ' bekleyen toplantı.'
                : mode === 'audio'
                  ? d?.segments.length
                    ? 'Metin korunacak.'
                    : 'Metin yok. Kaydın tek kopyasını kaybedebilirsin.'
                  : '“' + d?.title + '” ve tüm içeriği bu Mac’ten silinecek.'}
            </p>
            {rows.some((r) => r.wavPath) && (
              <p>
                Bağlı ses dosyaları ·{' '}
                {size(rows.reduce((n, r) => n + r.bytes, 0))}
              </p>
            )}
            <p>Bu işlem geri alınamaz. Dışa aktarılan dosyalar korunur.</p>
            <div className="row">
              <button onClick={close}>Vazgeç</button>
              <button
                className="danger"
                onClick={() => {
                  void h.remove(rows, mode === 'audio');
                  close();
                }}
              >
                Kalıcı olarak sil
              </button>
            </div>
          </>
        )}
        {mode === 'retry' && m && (
          <>
            <h2>Metni yenile?</h2>
            <p>
              Başarılı olursa mevcut metin ve konuşmacı düzenlemeleri değişecek.
            </p>
            <button
              className="primary"
              onClick={() => {
                void h.transcribe(m);
                close();
              }}
            >
              Yeniden yazıya dök
            </button>
          </>
        )}
        {(mode === 'speaker' || mode === 'title') && m && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (mode === 'title') h.edit({ title: value.trim() });
              else h.rename(id, value, merge);
              close();
            }}
          >
            <h2>{mode === 'title' ? 'Toplantı adı' : 'Konuşmacıyı düzenle'}</h2>
            <input
              aria-label="Ad"
              autoFocus
              maxLength={140}
              disabled={!!merge}
              value={value}
              onChange={(e) => set(e.target.value)}
              placeholder={mode === 'speaker' ? id : 'Başlık'}
            />
            {mode === 'speaker' && (
              <>
                <p>Değişiklik yalnızca bu toplantı için geçerli.</p>
                <select
                  value={merge}
                  aria-label="Birleştir"
                  onChange={(e) => into(e.target.value)}
                >
                  <option value="">Birleştirme</option>
                  {people
                    .filter((key) => key !== id)
                    .map((key) => (
                      <option key={key} value={key}>
                        {speaker(m, key)} ile birleştir
                      </option>
                    ))}
                </select>
              </>
            )}
            <button
              className="primary"
              disabled={mode === 'title' && !value.trim()}
            >
              <Check />
              {merge ? 'Birleştir' : 'Kaydet'}
            </button>
          </form>
        )}
        {mode === 'export' && m && (
          <>
            <h2>Dışa aktar</h2>
            <div className="row">
              {(Object.keys(formats) as (keyof typeof formats)[]).map((k) => (
                <button
                  aria-pressed={format === k}
                  key={k}
                  onClick={() => choose(k)}
                >
                  {k.toUpperCase()}
                </button>
              ))}
            </div>
            <textarea rows={9} readOnly value={output()} />
            <div className="row">
              <button
                onClick={async () => {
                  const ok = await copyToClipboard(output());
                  close();
                  if (ok) h.setNotice('Panoya kopyalandı.');
                  else h.setError('Kopyalanamadı.');
                }}
              >
                Kopyala
              </button>
              <button
                className="primary"
                onClick={() => {
                  downloadFile(
                    output(),
                    m.data.title.replace(/[/:]/g, '-') + '.' + format,
                    'text/plain',
                  );
                  close();
                }}
              >
                Kaydet
              </button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
