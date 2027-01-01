import { MeetingMenu } from './components/MeetingMenu';
import { Memory, useMemory } from './components/Memory';
import { tr } from './services/memory';
import { VoiceSettings, Enrollment, Suggestions } from './components/Voices';
import { available, eligible, profileTarget } from './services/voices';
import { appLanguage, setAppLanguage, type Language } from './i18n';
import { Languages, SpeechLanguage } from './components/OutputLanguage';
import { msg, locale } from './i18n';
import { ArchivePanel } from './components/ArchivePanel';
import { LiveSpeakers, LiveLine, Incoming } from './components/LiveSpeakers';
import {
  AssistantPanel,
  PlanFields,
  AssistantSettings,
} from './components/Assistant';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Play,
  Database,
  Users,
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
  AudioWaveform,
  NotebookText,
  Sparkles,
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
  sourceLabel,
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
  | 'memory'
  | 'research'
  | 'all'
  | 'audio'
  | 'exclude'
  | 'delete'
  | 'title'
  | 'speaker'
  | 'assistant'
  | 'enable'
  | 'voices'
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
  (bytes / 1048576).toLocaleString(locale(), { maximumFractionDigits: 2 }) +
  ' MB';
export default function App() {
  const c = useTauriWhisper(),
    h = useMeetings(c.ensureLanguage);
  const memory = useMemory(h);
  const [ui, setUi] = useState(appLanguage);
  const [retryLanguage, retryIn] = useState<Language>('tr');
  useEffect(() => {
    document.documentElement.lang = ui;
  }, [ui]);
  const [voiceRevision, bumpVoice] = useState(0);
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
    h.busy !== msg('Siliniyor…');
  const people = m ? speakers(m) : [];
  const rows = mode === 'all' ? h.items : m ? [m] : [];
  const a = h.assistant;
  const activeSession =
    a.session && !a.session.disabled ? a.session : undefined;
  const [archiveId, setArchiveId] = useState('');
  const archived =
    !!m &&
    !h.live &&
    m.id === archiveId &&
    !m.deletionPending &&
    !m.interrupted;
  useEffect(() => setArchiveId(''), [m?.id, h.live]);
  const panel = h.live && activeSession && a.open;
  const close = () => {
    open('');
  };
  useEffect(() => {
    if (mode === 'voices') bumpVoice((n) => n + 1);
  }, [mode]);
  useEffect(() => {
    if (!mode || mode === 'assistant') void a.reload();
  }, [mode]);
  function jumpTo(ms: number, index?: number) {
    if (!d) return;
    const i = index ?? d.segments.findIndex((s) => s.start_ms === ms);
    if (i < 0) {
      h.setError(
        msg('Kaynak satır bulunamadı. Transkript yenilenmiş olabilir.'),
      );
      close();
      return;
    }
    close();
    go({ index: i });
  }
  const editSpeaker = useCallback(
    (key: string) => {
      who(key);
      set(d?.names[key] || '');
      into('');
      open('speaker');
    },
    [d?.names],
  );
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
    follow.current = jump.index < 0;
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
          : new Date(d!.createdAt).toLocaleString(locale()),
      getSpeakerDisplayName: (key) => speaker(m!, key),
    });
  return (
    <>
      {!panel && !archived && (
        <Catalog
          h={h}
          open={open}
          choose={(key, index = -1) => {
            h.select(key);
            go({ index });
            h.setNotice('');
          }}
        />
      )}
      <main className={panel || archived ? 'withAssistant' : ''}>
        <header className={m && !h.live ? 'savedHeader' : ''}>
          <span>
            {h.live
              ? msg('Canlı transkript')
              : m
                ? msg('Toplantı ayrıntıları')
                : new Date().toLocaleDateString(locale(), {
                    weekday: 'long',
                    day: 'numeric',
                    month: 'long',
                    year: 'numeric',
                  })}
          </span>
          {h.live && (
            <button
              className="noteAction"
              onClick={() => {
                if (activeSession) a.show(!a.open);
                else if (a.session?.disabled) {
                  a.session.pause(false);
                  a.show(true);
                } else open('enable');
              }}
              title={activeSession?.provider.base}
            >
              <Sparkles />
              {activeSession
                ? (activeSession.paused
                    ? msg('Duraklatıldı')
                    : activeSession.provider.name) +
                  (panel ? msg(' · Gizle') : msg(' · Göster'))
                : msg('Canlı Asistan')}
            </button>
          )}
          {h.live ? (
            <button className="danger" disabled={!!h.busy} onClick={h.stop}>
              <Square fill="currentColor" />
              {time(d!.durationMs)} {msg('· Bitir')}
            </button>
          ) : m && d ? (
            <div className="meetingActions">
              {!m.interrupted && (m.snapshot || d.segments.length > 0) && (
                <button
                  className="primary"
                  aria-expanded={archived}
                  disabled={h.locked || m.deletionPending}
                  onClick={() => setArchiveId(archived ? '' : m.id)}
                >
                  <Sparkles />
                  {archived ? tr('Kapat', 'Close') : tr('Asistan', 'Assistant')}
                </button>
              )}
              {a.saving.includes(m.id) && (
                <small role="status">{msg('Son analiz kaydediliyor…')}</small>
              )}
              {(d.notes || (!!d.segments.length && !m.interrupted)) && (
                <button
                  className="meetingNotes"
                  disabled={h.locked || m.deletionPending}
                  onClick={() => open('notes')}
                >
                  <NotebookText />
                  {d.notes ? tr('Notlar', 'Notes') : tr('Özetle', 'Summarize')}
                </button>
              )}
              <MeetingMenu key={m.id}>
                {' '}
                <button
                  disabled={!d.segments.length}
                  onClick={() => open('export')}
                >
                  <Download />
                  {msg('Dışa aktar')}
                </button>
                {hasAudio(m) && (
                  <button
                    disabled={h.locked || !c.isModelLoaded}
                    onClick={() => {
                      retryIn(d.language || 'tr');
                      open('retry');
                    }}
                  >
                    <RefreshCw />
                    {d.segments.length
                      ? msg('Yeniden yazıya dök')
                      : msg('Yazıya dök')}
                  </button>
                )}
                {!m.interrupted && (
                  <button
                    disabled={h.locked || m.deletionPending}

                    onClick={() =>
                      d.memoryOff
                        ? h.edit({ memoryOff: false })
                        : open('exclude')
                    }
                  >
                    <Database />
                    {d.memoryOff
                      ? tr(
                          'Arşiv aramasına dahil et',
                          'Include in archive search',
                        )
                      : tr(
                          'Arşiv aramasından çıkar',
                          'Exclude from archive search',
                        )}
                  </button>
                )}
                <hr />
                {m.wavPath && (
                  <button
                    className="red"
                    disabled={h.locked}
                    onClick={() => open('audio')}
                  >
                    <AudioWaveform />
                    {m.missing
                      ? msg('Eksik ses bağlantısını kaldır')
                      : msg('Sesi sil') + ' · ' + size(m.bytes)}
                  </button>
                )}
                <button
                  disabled={h.locked}
                  className="red"
                  onClick={() => open('delete')}
                >
                  <Trash2 />
                  {msg('Toplantıyı sil')}
                </button>
              </MeetingMenu>
            </div>
          ) : (
            <button
              className={'status ' + (c.isModelLoaded ? 'ok' : '')}
              disabled={h.locked}
              onClick={() => open('settings')}
            >
              <i />
              {c.isModelLoaded
                ? msg('Model hazır · Ayarlar')
                : c.isLoading
                  ? msg('Hazırlanıyor…')
                  : msg('Ayarları aç')}
              <ChevronDown />
            </button>
          )}
        </header>
        {h.busy && (
          <div className="message">
            {h.busy}
            {h.busy === msg('Yazıya dökülüyor') && ' %' + h.progress}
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
                {msg('Tekrar kaydet')}
              </button>
            ) : (
              <button
                aria-label={msg('Kapat')}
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
            <div
              className={
                h.live ? 'summary liveSummary' : 'summary savedSummary'
              }
            >
              <div className="row">
                <h1>{d.title}</h1>
                <button
                  title={msg('Adı değiştir')}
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
                {date(m)} · {time(d.durationMs)} · {sourceLabel(d)} ·{' '}
                {d.language === 'en' ? 'EN' : 'TR'} ·{' '}
                {m.wavPath && !m.missing
                  ? h.live
                    ? msg('Ses saklanıyor')
                    : size(m.bytes) + msg(' ses')
                  : msg('Yalnızca metin')}
              </p>

              {(m.interrupted || d.issue || m.missing || m.deletionPending) && (
                <div className="message warning">
                  {m.interrupted && msg('Toplantı kesintiye uğradı. ')}
                  {d.issue} {m.missing && msg('Ses dosyası bulunamadı.')}
                  {m.deletionPending &&
                    msg('Silme tamamlanamadı. Tekrar dene.')}
                </div>
              )}
              {h.live ? (
                <LiveSpeakers
                  m={m}
                  mic={h.micId}
                  edit={editSpeaker}
                  recent={h.recent}
                />
              ) : (
                <div className="meetingMeta">
                  {!!people.length && (
                    <details key={'people-' + m.id} className="participants">
                      <summary>
                        <Users size={14} />
                        {people.length}{' '}
                        {tr(
                          'konuşmacı',
                          people.length === 1 ? 'speaker' : 'speakers',
                        )}
                        <ChevronDown size={13} />
                      </summary>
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
                    </details>
                  )}
                  <Tags key={m.id} m={m} h={h} />
                  {d.memoryOff && (
                    <small>
                      {tr(
                        'Arşiv araması dışında',
                        'Excluded from archive search',
                      )}
                    </small>
                  )}
                </div>
              )}
              {available(m, h.live) && people.some(eligible) && !h.unsaved && (
                <Suggestions
                  key={m.id + String(h.live) + String(voiceRevision)}
                  m={m}
                  live={h.live}
                  busy={!!h.busy}
                  rename={h.rename}
                  edit={editSpeaker}
                />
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
              {!d.segments.length && !h.partial.Mic && !h.partial.System && (
                <div className="empty">
                  {h.live ? <AudioLines size={36} /> : <FileText size={36} />}
                  <b>
                    {h.live
                      ? msg('Konuşma bekleniyor…')
                      : hasAudio(m)
                        ? msg('Bu kayıt henüz yazıya dökülmedi.')
                        : msg('Konuşma metni yok.')}
                  </b>
                </div>
              )}
              {d.segments.map((s, i) =>
                h.live ? (
                  <LiveLine
                    key={s.speaker_id + '-' + s.start_ms + '-' + s.text}
                    line={s}
                    index={i}
                    match={i === jump.index}
                    name={speaker(m, s.speaker_id)}
                    edit={editSpeaker}
                  />
                ) : (
                  <div
                    id={'line-' + i}
                    className={
                      'line savedLine ' +
                      (i === active
                        ? 'playing'
                        : i === jump.index
                          ? 'match'
                          : '')
                    }
                    key={i}
                  >
                    {playable ? (
                      <button
                        className="timestamp"
                        aria-label={time(s.start_ms) + msg(' konumundan dinle')}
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
                        title={msg('Adı değiştir')}
                        disabled={!!h.busy || h.unsaved}
                        className={'color' + (people.indexOf(s.speaker_id) % 5)}
                        onClick={() => editSpeaker(s.speaker_id)}
                      >
                        {speaker(m, s.speaker_id)}
                      </button>
                      <p>{s.text}</p>
                    </div>
                  </div>
                ),
              )}
              {h.live && (
                <Incoming micName={speaker(m, h.micId)} partial={h.partial} />
              )}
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
            <Setup
              c={c}
              h={h}
              configure={() => open('llm')}
              settings={() => open('settings')}
            />
          </div>
        )}
      </main>
      {archived && m && (
        <ArchivePanel
          research={() => open('research')}
          key={m.id}
          m={m}
          a={a}
          jump={jumpTo}
          close={() => setArchiveId('')}
          configure={() => open('llm')}
          locked={h.locked}
          save={h.saveNotes}
          play={playable ? (ms) => player.current?.seek(ms) : undefined}
        />
      )}
      {panel && m && (
        <AssistantPanel
          research={() => open('research')}
          a={a}
          m={m}
          jump={jumpTo}
        />
      )}
      <dialog
        className={
          mode === 'memory' || mode === 'research'
            ? 'memoryDialog'
            : [
                  'settings',
                  'voices',
                  'llm',
                  'notes',
                  'assistant',
                  'enable',
                ].includes(mode)
              ? 'notesDialog'
              : ''
        }
        ref={box}
        onCancel={close}
      >
        <button className="x" onClick={close} aria-label={msg('Kapat')}>
          <X />
        </button>
        {(mode === 'memory' || mode === 'research') && (
          <Memory
            h={h}
            memory={memory}
            context={mode === 'research' ? m : undefined}
            configure={() => open('llm')}
            open={(s) => {
              const meeting = h.items.find((x) => x.id === s.meeting);
              if (!meeting || h.live) return;
              const index = meeting.data.segments.findIndex(
                (x) => x.start_ms === s.at,
              );
              h.select(s.meeting);
              setArchiveId('');
              go({ index: s.index < 0 ? -1 : index });
              close();
            }}
          />
        )}
        {mode === 'enable' && (
          <>
            <h2>{msg('Canlı Asistan')}</h2>
            {a.providers.length ? (
              <>
                <PlanFields
                  a={a}
                  items={h.items.filter((x) => x.id !== m?.id)}
                  title={d?.title}
                />
                <p>
                  {msg(
                    'Bu toplantının başından itibaren kesinleşmiş konuşmalar analiz edilecek.',
                  )}
                </p>
                <button
                  className="primary"
                  disabled={!a.provider}
                  onClick={() => {
                    h.edit({ links: a.plan.links });
                    a.enable();
                    close();
                  }}
                >
                  {msg('Asistanı başlat')}
                </button>
              </>
            ) : (
              <button onClick={() => open('llm')}>
                {msg('Sağlayıcı ekle')}
              </button>
            )}
          </>
        )}

        {['settings', 'voices', 'llm', 'assistant'].includes(mode) && (
          <>
            <h2>{msg('Ayarlar')}</h2>
            <div className="row noteTabs">
              <button
                aria-pressed={mode === 'settings'}
                onClick={() => open('settings')}
              >
                {msg('Transkript')}
              </button>
              <button aria-pressed={mode === 'llm'} onClick={() => open('llm')}>
                {msg('Toplantı notları')}
              </button>
              <button
                aria-pressed={mode === 'assistant'}
                onClick={() => open('assistant')}
              >
                {msg('Canlı Asistan')}
              </button>
              <button
                aria-pressed={mode === 'voices'}
                onClick={() => open('voices')}
              >
                {msg('Ses profilleri')}
              </button>
            </div>
          </>
        )}
        {mode === 'voices' && (
          <VoiceSettings diarization={c.diarizationEnabled} />
        )}
        {mode === 'assistant' && (
          <AssistantSettings a={a} configure={() => open('llm')} />
        )}
        {mode === 'llm' && (
          <NoteSettings
            back={
              m && !h.live && d?.segments.length && !m.interrupted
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
        {mode === 'settings' && (
          <label>
            {msg('Uygulama dili')}
            <select
              value={ui}
              onChange={(e) => {
                setAppLanguage(e.target.value as Language);
                setUi(e.target.value as Language);
              }}
            >
              <Languages />
            </select>
          </label>
        )}
        {mode === 'settings' && <Settings c={c} close={close} />}
        {mode === 'settings' && !!h.items.length && (
          <details className="archiveCleanup">
            <summary>{tr('Arşiv yönetimi', 'Archive management')}</summary>
            <button
              className="red"
              disabled={h.locked}
              onClick={() => open('all')}
            >
              <Trash2 />
              {msg('Tüm arşivi temizle')}
            </button>
          </details>
        )}
        {mode === 'exclude' && m && (
          <>
            <h2>
              {tr(
                'Arşiv aramasından çıkarılsın mı?',
                'Exclude from archive search?',
              )}
            </h2>
            <p>
              {tr(
                'Bu toplantıya atıf yapan arşiv sohbeti yanıtları silinir. Toplantı kaydı, transkript, notlar ve toplantının kendi sohbeti korunur.',
                'Archive exchanges referencing this meeting will be deleted. Its recording, transcript, notes and individual chat will be kept.',
              )}
            </p>
            <div className="row">
              <button onClick={close}>{msg('Vazgeç')}</button>
              <button
                className="red"
                disabled={h.locked}
                onClick={() => {
                  void h.edit({ memoryOff: true });
                  close();
                }}
              >
                {tr('Aramadan çıkar', 'Exclude')}
              </button>
            </div>
          </>
        )}
        {(mode === 'all' || mode === 'audio' || mode === 'delete') && (
          <>
            <h2>
              {mode === 'all'
                ? msg('Tüm arşivi temizle?')
                : mode === 'audio'
                  ? m?.missing
                    ? msg('Eksik ses bağlantısını kaldır')
                    : msg('Yalnızca sesi sil?')
                  : msg('Toplantıyı sil?')}
            </h2>
            <p>
              {mode === 'all' ? (
                msg('Filtrelerden bağımsız olarak tüm arşiv silinecek. ') +
                rows.length +
                msg(' toplantı, ') +
                rows.filter((r) => r.wavPath && !r.missing).length +
                msg(' ses dosyası ve ') +
                rows.filter(pending).length +
                msg(' bekleyen toplantı.')
              ) : mode === 'audio' ? (
                <>
                  <strong>“{d?.title}”</strong>{' '}
                  {msg(
                    'Toplantı, transkript, notlar, asistan analizi ve sohbet geçmişi korunacak.',
                  )}
                </>
              ) : (
                '“' + d?.title + msg('” ve tüm içeriği bu Mac’ten silinecek.')
              )}
            </p>
            {mode === 'audio' && !m?.missing && (
              <>
                <p>
                  {msg(
                    'Ses dosyası silindikten sonra kaydı dinleyemez veya yeniden yazıya dökemezsin.',
                  )}
                </p>
                {!d?.segments.length && (
                  <p className="message warning">
                    {msg('Metin yok. Kaydın tek kopyasını kaybedebilirsin.')}
                  </p>
                )}
              </>
            )}
            {rows.some((r) => r.wavPath && !r.missing) && (
              <p>
                {mode === 'audio'
                  ? msg('Boşaltılacak alan ·')
                  : msg('Bağlı ses dosyaları ·')}{' '}
                {size(rows.reduce((n, r) => n + r.bytes, 0))}
              </p>
            )}
            <p>
              {msg('Bu işlem geri alınamaz. Dışa aktarılan dosyalar korunur.')}
            </p>
            <div className="row">
              <button onClick={close}>{msg('Vazgeç')}</button>
              <button
                className="danger"
                onClick={() => {
                  void h.remove(rows, mode === 'audio');
                  close();
                }}
              >
                {mode === 'audio'
                  ? m?.missing
                    ? msg('Bağlantıyı kaldır')
                    : msg('Yalnızca sesi sil')
                  : msg('Kalıcı olarak sil')}
              </button>
            </div>
          </>
        )}
        {mode === 'retry' && m && (
          <>
            <h2>
              {m.data.segments.length
                ? msg('Metni yenile?')
                : msg('Yazıya dök')}
            </h2>
            <SpeechLanguage value={retryLanguage} change={retryIn} />
            {!!m.data.segments.length && (
              <p>
                {msg(
                  'Başarılı olursa mevcut metin ve konuşmacı düzenlemeleri değişecek.',
                )}
              </p>
            )}
            <button
              className="primary"
              onClick={() => {
                void h.transcribe(m, retryLanguage);
                close();
              }}
            >
              {m.data.segments.length
                ? msg('Yeniden yazıya dök')
                : msg('Yazıya dök')}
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
            <h2>
              {mode === 'title'
                ? msg('Toplantı adı')
                : msg('Konuşmacıyı düzenle')}
            </h2>
            <input
              aria-label={msg('Ad')}
              autoFocus
              maxLength={140}
              disabled={!!merge}
              value={value}
              onChange={(e) => set(e.target.value)}
              placeholder={mode === 'speaker' ? speaker(m, id) : msg('Başlık')}
            />
            {mode === 'speaker' && (
              <>
                <p>{msg('Değişiklik yalnızca bu toplantı için geçerli.')}</p>
                <select
                  value={merge}
                  aria-label={msg('Birleştir')}
                  onChange={(e) => into(e.target.value)}
                >
                  <option value="">{msg('Birleştirme')}</option>
                  {people
                    .filter((key) => key !== id)
                    .map((key) => (
                      <option key={key} value={key}>
                        {ui === 'en'
                          ? msg('ile birleştir') + ' ' + speaker(m, key)
                          : speaker(m, key) + ' ' + msg('ile birleştir')}
                      </option>
                    ))}
                </select>
                {!merge && eligible(id) && available(m, h.live) && (
                  <Enrollment
                    key={m.id + id}
                    m={m}
                    live={h.live}
                    id={id}
                    value={value}
                    save={(hit) => {
                      const target = profileTarget(m, id, hit);
                      if (target === null) {
                        // Enrollment succeeded. Leave the existing merge picker open.
                        set(hit.name);
                        return;
                      }
                      h.rename(id, hit.name, target, hit.id);
                      close();
                    }}
                  />
                )}
              </>
            )}
            <button
              className="primary"
              disabled={mode === 'title' && !value.trim()}
            >
              <Check />
              {merge ? msg('Birleştir') : msg('Kaydet')}
            </button>
          </form>
        )}
        {mode === 'export' && m && (
          <>
            <h2>{msg('Dışa aktar')}</h2>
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
                  if (ok) h.setNotice(msg('Panoya kopyalandı.'));
                  else h.setError(msg('Kopyalanamadı.'));
                }}
              >
                {msg('Kopyala')}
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
                {msg('Kaydet')}
              </button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
