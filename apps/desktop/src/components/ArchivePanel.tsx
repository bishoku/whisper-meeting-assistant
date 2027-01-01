import { ChatComposer, useChatScroll } from './ChatComposer';
import { tr } from '../services/memory';
import { toolMarkup, toolFailure } from '../services/toolReply';
import { errorMessage, msg, locale } from '../i18n';
import { useEffect, useState, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  PanelRightClose,
  Sparkles,
  Trash2,
  NotebookPen,
  Play,
} from 'lucide-react';
import { AnalysisView, Tabs } from './Assistant';
import { ChatAnswer } from './ChatAnswer';
import { ResizablePanel } from './ResizablePanel';
import type { Assistant } from '../hooks/useAssistant';
import type { Meeting } from '../types';
import { speaker } from '../services/meetingStorage';
import {
  askMeeting,
  resolveSource,
  toolLabels,
  Unsupported,
  type Mode,
  type Turn,
  type Source,
} from '../services/meetingChat';
import { formatMsToShortTime as time } from '../utils/exportTranscript';
import './archivePanel.css';

const modes = {
  get auto() {
    return msg('Yerel sorgular');
  },
  get json() {
    return msg('JSON sorguları');
  },
  get snapshot() {
    return msg('Yalnızca analiz');
  },
  get full() {
    return msg('Tam transkript');
  },
};
import { ResearchButton } from './Memory';
type Props = {
  research: () => void;
  m: Meeting;
  a: Assistant;
  close: () => void;
  configure: () => void;
  locked: boolean;
  jump: (ms: number, index?: number) => void;
  play?: (ms: number) => void;
  save: (note: Meeting['data']['notes']) => Promise<void>;
};
export function ArchivePanel({
  research,
  m,
  a,
  close,
  configure,
  locked,
  jump,
  play,
  save,
}: Props) {
  const [tab, setTab] = useState(m.snapshot ? 0 : 2);
  const [providerId, choose] = useState('');
  const provider = a.providers.find(
    (p) => p.id === (providerId || a.provider?.id),
  );
  const [model, selectModel] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [mode, setMode] = useState<Mode>('auto');
  const [notes, setNotes] = useState(false);
  const [turns, setTurns] = useState<Turn[]>([]);
  const questionBox = useRef<HTMLTextAreaElement>(null);
  const [question, setQuestion] = useState('');
  const [streaming, stream] = useState('');
  const [busy, status] = useState(msg('Sohbet yükleniyor…'));
  const [error, fail] = useState('');
  const [notice, notify] = useState('');
  const [confirm, ask] = useState('');
  const [unsupported, suggest] = useState(false);
  const [elapsed, tick] = useState(0);
  const [retry, keep] = useState<Turn>();
  const controller = useRef<AbortController>();

  const snapshot = m.snapshot;
  const saving = a.saving.includes(m.id);
  const disabled = !!busy || locked;
  const currentModel = model.trim() || provider?.model || '';
  const includeNotes = !!m.data.notes && notes && !snapshot;
  useEffect(() => {
    let mounted = true;
    invoke<Turn[]>('meeting_chat', { id: m.id })
      .then((rows) => {
        if (mounted) setTurns(rows);
      })
      .catch((e) => {
        if (mounted) fail(errorMessage(e));
      })
      .finally(() => {
        if (mounted) status('');
      });
    return () => {
      mounted = false;
      controller.current?.abort();
    };
  }, [m.id]);
  const scroll = useChatScroll(
    tab === 2 || !snapshot,
    String(tab),
    streaming,
    turns.length,
  );
  function reset() {
    ask('');
    fail('');
    notify('');
    suggest(false);
  }
  async function store(turn: Turn) {
    try {
      await invoke('save_chat_turn', { id: m.id, turn });
      keep(undefined);
      setTurns((rows) => [...rows, turn]);
      setQuestion('');
    } catch (e) {
      keep(turn);
      throw Error(msg('Yanıt kaydedilemedi. ') + errorMessage(e));
    }
  }
  async function run(action: () => Promise<void>) {
    reset();
    status(msg('İşleniyor…'));
    try {
      await action();
    } catch (e) {
      fail(e instanceof Error ? e.message : errorMessage(e));
      suggest(e instanceof Unsupported);
    } finally {
      status('');
    }
  }
  function send(approved = false) {
    if (disabled || !provider || !question.trim() || !currentModel) return;
    if (mode === 'full' && !approved) {
      reset();
      ask('full');
      return;
    }
    void run(async () => {
      const control = new AbortController();
      controller.current = control;
      const start = Date.now();
      tick(0);
      const timer = window.setInterval(
        () => tick(Math.floor((Date.now() - start) / 1000)),
        1000,
      );
      try {
        status(msg('Yanıt hazırlanıyor…'));
        const turn = await askMeeting(
          m,
          { ...provider, model: currentModel },
          question.trim(),
          mode,
          turns,
          includeNotes,
          status,
          control.signal,
          stream,
        );
        if (!control.signal.aborted) {
          controller.current = undefined;
          await store(turn);
        }
      } catch (e) {
        if (!control.signal.aborted) throw e;
        notify(tr('Yanıt durduruldu.', 'Reply stopped.'));
      } finally {
        stream('');
        window.clearInterval(timer);
        controller.current = undefined;
        tick(0);
      }
    });
  }
  function erase(id?: string) {
    void run(async () => {
      await invoke('delete_chat', { id: m.id, turnId: id || null });
      setTurns((old) => old.filter((t) => id && t.id !== id));
    });
  }
  function append(t: Turn) {
    void run(async () => {
      const old = m.data.notes;
      const block =
        '### ' +
        t.question +
        '\n\n' +
        t.answer.replace(/\[S(\d+)\]/g, (label, id) => {
          const r = t.sources.find((x) => x.id === Number(id));
          return r ? '[' + time(r.at) + ']' : label;
        });
      await save({
        ...old,
        text: [old?.text, block].filter(Boolean).join('\n\n'),
        provider: old?.provider || t.provider,
        model: old?.model || t.model,
        createdAt: old?.createdAt || new Date().toISOString(),
      });
      notify(msg('Yanıt toplantı notlarına eklendi.'));
    });
  }
  function source(r: Source) {
    return resolveSource(m, r) ? (
      <button className="cite" onClick={() => jump(r.at, r.id - 1)}>
        {time(r.at)}
      </button>
    ) : (
      <small>{msg('Kaynak değişti')}</small>
    );
  }
  const chat = tab === 2 || !snapshot;
  return (
    <ResizablePanel label={msg('Toplantı asistanı')}>
      <div className="panelHead">
        <div className="row">
          <Sparkles />
          <strong>{msg('Toplantı asistanı')}</strong>
          <button aria-label={msg('Paneli kapat')} onClick={close}>
            <PanelRightClose />
          </button>
        </div>
        {!chat && snapshot && (
          <small>
            {snapshot.provider} ·{' '}
            {new Date(snapshot.generatedAt).toLocaleString(locale())}
            <br />
            {time(snapshot.analyzedUntilMs)} {msg('konumuna kadar ·')}{' '}
            {snapshot.count}/{m.data.segments.length} {msg('bölüm ·')}{' '}
            {snapshot.estimated ? '≈ ' : ''}
            {snapshot.tokens} {msg('token')}
          </small>
        )}
      </div>
      {snapshot && (
        <Tabs
          tab={tab}
          live
          select={(i) => {
            setTab(i);
            ask('');
          }}
        />
      )}
      {chat && !m.data.memoryOff && (
        <ResearchButton open={research} disabled={disabled} />
      )}
      {chat && (
        <details className="archiveOptions">
          <summary>
            {provider
              ? provider.name + ' · ' + currentModel
              : msg('Sağlayıcı seç')}{' '}
            · {modes[mode]}
          </summary>
          <fieldset disabled={disabled} className="chatOptions">
            <label>
              {msg('Sağlayıcı')}
              <select
                value={provider?.id || ''}
                onChange={(e) => {
                  choose(e.target.value);
                  selectModel('');
                  setModels([]);
                  reset();
                }}
              >
                <option disabled value="">
                  {msg('Sağlayıcı seç')}
                </option>
                {a.providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.model}
                  </option>
                ))}
              </select>
            </label>
            {provider && (
              <>
                <small>{provider.base}</small>
                <label>
                  Model
                  <div className="row">
                    <input
                      list="archiveModels"
                      placeholder={provider.model}
                      value={model}
                      onChange={(e) => {
                        selectModel(e.target.value);
                        reset();
                      }}
                    />
                    <datalist id="archiveModels">
                      {models.map((id) => (
                        <option value={id} key={id} />
                      ))}
                    </datalist>
                    <button
                      type="button"
                      onClick={() =>
                        run(async () => {
                          const { id, name, base, model, generation } =
                            provider;
                          setModels(
                            await invoke('list_note_models', {
                              input: {
                                id,
                                name,
                                base,
                                model,
                                generation,
                                apiKey: null,
                                removeKey: false,
                              },
                            }),
                          );
                          notify(
                            msg(
                              'Modeller hazır. Model alanından seçebilirsin.',
                            ),
                          );
                        })
                      }
                    >
                      {msg('Listele')}
                    </button>
                  </div>
                </label>
              </>
            )}
            <label>
              {msg('Veri erişimi')}
              <select
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value as Mode);
                  reset();
                }}
              >
                {Object.entries(modes).map(([v, t]) => (
                  <option
                    key={v}
                    value={v}
                    disabled={v === 'snapshot' && !snapshot && !includeNotes}
                  >
                    {t}
                  </option>
                ))}
              </select>
            </label>
            {!snapshot && m.data.notes && (
              <label className="includeNotes">
                <input
                  type="checkbox"
                  checked={notes}
                  onChange={(e) => {
                    setNotes(e.target.checked);
                    reset();
                    if (!e.target.checked && mode === 'snapshot')
                      setMode('auto');
                  }}
                />
                {msg('Kayıtlı notları dahil et')}
              </label>
            )}
            <small>
              {mode === 'snapshot'
                ? msg('Transkript sorgulanmaz.')
                : mode === 'full'
                  ? msg('Her soru için tam metin gönderimi ayrıca onaylanır.')
                  : msg(
                      'Yalnızca bu toplantıda en fazla dört sınırlı sorgu. Araç desteği yoksa tam transkripti seçebilirsin.',
                    )}
            </small>
            <button onClick={configure}>{msg('Sağlayıcı ayarları')}</button>
            {turns.length > 0 && (
              <button className="red" onClick={() => ask('all')}>
                {msg('Sohbeti temizle')}
              </button>
            )}
          </fieldset>
        </details>
      )}
      <div className="panelScroll" {...scroll.feed}>
        {!chat && snapshot ? (
          <>
            {snapshot.count !== m.data.segments.length && (
              <p className="message warning">
                {msg('Analiz transkriptin tamamını kapsamayabilir.')}
              </p>
            )}
            <AnalysisView snapshot={snapshot} tab={tab} jump={jump} />
          </>
        ) : (
          <>
            {!turns.length && (
              <section>
                <h3>{msg('Bu toplantıya sor')}</h3>
                <p>
                  {snapshot
                    ? msg('Yanıtlar kayıtlı analizden başlar.')
                    : msg('Bu toplantıda kayıtlı analiz yok.')}{' '}
                  {mode === 'snapshot'
                    ? msg('Transkript kapalı.')
                    : mode === 'full'
                      ? msg('Tam metin yalnızca onayınla paylaşılır.')
                      : msg(
                          'Gerekirse ilgili transkript bölümleri seçtiğin modele gönderilir.',
                        )}
                </p>
                <small>
                  {msg(
                    'Sohbet bu Mac’te saklanır. Aynı sağlayıcı, model ve erişim seçimiyle son 5 soru ve yanıt bağlama eklenir.',
                  )}
                </small>
              </section>
            )}
            {turns.map((t) => (
              <section key={t.id} className="archiveTurn">
                <div className="bubble">{t.question}</div>
                {toolMarkup(t.answer) ? (
                  <p role="status">{toolFailure()}</p>
                ) : (
                  <ChatAnswer
                    text={t.answer}
                    cite={(id) => {
                      const r = t.sources.find((x) => x.id === id);
                      return r ? source(r) : <span>[S{id}]</span>;
                    }}
                  />
                )}
                <details>
                  <summary>
                    {t.provider} · {t.estimated ? '≈ ' : ''}
                    {t.tokens} {msg('token ·')} {(t.duration / 1000).toFixed(1)}{' '}
                    {msg('sn')}
                  </summary>
                  <small>
                    {t.model} · {new Date(t.createdAt).toLocaleString(locale())}
                    <br />
                    {t.snapshot ? msg('Analiz · ') : ''}
                    {t.notes ? msg('Notlar · ') : ''}
                    {modes[t.mode]} ·{' '}
                    {t.mode === 'full' ? t.total : t.sources.length}{' '}
                    {msg('bölüm')}
                  </small>
                  {t.tools.length > 0 && (
                    <p>
                      {t.tools
                        .map((k) => toolLabels[k] || msg('Bilinmeyen sorgu'))
                        .join(' · ')}
                    </p>
                  )}
                  {t.sources.map((r) => {
                    const line = resolveSource(m, r);
                    return (
                      <div className="chatSource" key={r.id}>
                        {source(r)}
                        {line && (
                          <>
                            {play && (
                              <button
                                aria-label={time(r.at) + msg(' konumunu dinle')}
                                onClick={() => play(r.at)}
                              >
                                <Play />
                              </button>
                            )}
                            {speaker(m, line.speaker_id)} · {line.text}
                          </>
                        )}
                      </div>
                    );
                  })}
                </details>
                <div className="turnActions">
                  {toolMarkup(t.answer) ? (
                    <button
                      disabled={disabled}
                      onClick={() => {
                        reset();
                        setQuestion(t.question);
                        questionBox.current?.focus();
                      }}
                    >
                      {tr('Soruyu tekrar kullan', 'Reuse question')}
                    </button>
                  ) : (
                    <button disabled={disabled} onClick={() => append(t)}>
                      <NotebookPen />
                      {msg('Notlara ekle')}
                    </button>
                  )}
                  <button
                    disabled={disabled}
                    aria-label={msg('Bu yanıtı sil')}
                    onClick={() => ask(t.id)}
                  >
                    <Trash2 />
                  </button>
                </div>
              </section>
            ))}
            {streaming && <section className="bubble">{streaming}</section>}
            {retry && (
              <section>
                <ChatAnswer text={retry.answer} />
                <button
                  disabled={disabled}
                  onClick={() => run(() => store(retry))}
                >
                  {msg('Kaydetmeyi tekrar dene')}
                </button>
              </section>
            )}
          </>
        )}
      </div>
      <div className="panelFoot">
        {error && (
          <p role="alert" className="message warning">
            {error}
          </p>
        )}
        {notice && <small role="status">{notice}</small>}
        {busy && (
          <small role="status">
            {busy} {elapsed ? elapsed + msg(' sn') : ''}
          </small>
        )}
        {confirm ? (
          <>
            <p>
              {confirm === 'full'
                ? msg(
                    'Bu soru, varsa kayıtlı analiz, tüm transkript ve konuşmacı adları ',
                  ) +
                  provider?.base +
                  msg(' adresindeki ') +
                  currentModel +
                  msg(' modeline gönderilecek. Ses paylaşılmaz.')
                : confirm === 'snapshot'
                  ? msg(
                      'Yalnızca analizi silmek istiyor musun? Sohbet ve transkript korunacak.',
                    )
                  : confirm === 'all'
                    ? msg('Bu toplantının sohbet geçmişi silinsin mi?')
                    : msg('Bu soru ve yanıt silinsin mi?')}
            </p>
            <div className="row">
              <button onClick={() => ask('')}>{msg('Vazgeç')}</button>
              <button
                disabled={disabled}
                className={confirm === 'full' ? 'primary' : 'red'}
                onClick={() => {
                  if (confirm === 'full') send(true);
                  else if (confirm === 'snapshot') {
                    void a.remove(m.id);
                    ask('');
                    setTab(2);
                  } else erase(confirm === 'all' ? undefined : confirm);
                }}
              >
                {confirm === 'full' ? msg('Tam metni gönder') : msg('Sil')}
              </button>
            </div>
          </>
        ) : !chat ? (
          <button
            className="red"
            disabled={disabled || saving}
            onClick={() => ask('snapshot')}
          >
            {saving ? msg('Son analiz kaydediliyor…') : msg('Analizi sil')}
          </button>
        ) : !provider ? (
          <button onClick={configure}>{msg('Sağlayıcı ayarla')}</button>
        ) : (
          <>
            {unsupported && (
              <div className="row">
                <button
                  onClick={() => {
                    reset();
                    setMode('json');
                  }}
                >
                  {msg('JSON seç')}
                </button>
                <button
                  onClick={() => {
                    reset();
                    setMode('full');
                    ask('full');
                  }}
                >
                  {msg('Tam metin seç')}
                </button>
              </div>
            )}
            {scroll.resume}
            <ChatComposer
              input={questionBox}
              question={question}
              set={setQuestion}
              scope={[
                tr('Bu toplantı', 'This meeting'),
                modes[mode],
                provider.name,
              ].join(' · ')}
              placeholder={msg('Bu toplantıya sor…')}
              limit={3000}
              disabled={disabled}
              blocked={!currentModel}
              send={() => send()}
              stop={
                controller.current
                  ? () => controller.current?.abort()
                  : undefined
              }
            />
          </>
        )}
      </div>
    </ResizablePanel>
  );
}
