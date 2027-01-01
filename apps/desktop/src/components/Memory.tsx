import { toolMarkup, toolFailure } from '../services/toolReply';
import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import {
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  ChevronDown,
  Trash2,
  RotateCcw,
  Send,
  Database,
  MessagesSquare,
  ArrowUpRight,
} from 'lucide-react';
import { locale, errorMessage } from '../i18n';
import {
  included,
  releaseLater,
  lookup,
  research,
  tr,
  type Hit,
  type Turn,
} from '../services/memory';
import type { Meeting } from '../types';
import type { useMeetings } from '../hooks/useMeetings';
import { formatMsToShortTime as time } from '../utils/exportTranscript';
import { ChatAnswer } from './ChatAnswer';
import './memory.css';
type Archive = ReturnType<typeof useMeetings>;
const sync = (action: string) => invoke<boolean>('memory_sync', { action });
export function useMemory(h: Archive) {
  const [paused, pause] = useState(
    () => localStorage.getItem('memory.off') === '1',
  );
  const [status, set] = useState(''),
    [revision, bump] = useState(0);
  const busy = h.live || !!h.busy || h.unsaved;
  const items = busy ? null : h.items;
  useEffect(() => {
    if (busy || paused) {
      void sync('stop').catch(() => {});
      return;
    }
    let stopped = false;
    const timer = setTimeout(async () => {
      try {
        set('working');
        while (!stopped && (await sync('next'))) {
          if (!stopped) await new Promise((r) => setTimeout(r, 60));
        }
        if (!stopped) {
          set('ready');
          releaseLater();
        }
      } catch {
        if (!stopped) set('failed');
      }
    }, 400);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [items, busy, paused, revision]);
  async function reset(off: boolean) {
    try {
      await sync('clear');
      localStorage.setItem('memory.off', off ? '1' : '0');
      pause(off);
      set('');
      bump((x) => x + 1);
    } catch {
      set('failed');
    }
  }
  return { paused, status: paused ? 'off' : busy ? 'busy' : status, reset };
}
export function useSuggestions(items: Meeting[], topic: string, omit?: string) {
  const [ids, update] = useState<string[]>([]);
  const allowed = items
    .filter((m) => included(m) && m.id !== omit)
    .map((m) => m.id)
    .join(',');
  useEffect(() => {
    update([]);
    if (
      !allowed ||
      topic.trim().length < 3 ||
      localStorage.getItem('memory.off') === '1'
    )
      return;
    let stale = false;
    const timer = setTimeout(() => {
      void lookup(allowed.split(','), 'get_related_meetings', {
        query: topic.slice(0, 360),
        limit: 3,
      })
        .then((hits) => {
          if (!stale) update(hits.map((h) => h.meeting));
        })
        .catch(() => {});
    }, 550);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [topic, allowed]);
  return ids;
}
export function ResearchButton({
  open,
  disabled,
}: {
  open: () => void;
  disabled?: boolean;
}) {
  return (
    <button className="researchAction" disabled={disabled} onClick={open}>
      <Database />
      {tr('Geçmiş toplantılara sor', 'Ask past meetings')}
    </button>
  );
}
const history = (scope: string, action = 'read', turn?: Turn) =>
  invoke<Turn[]>('memory_history', { scope, action, turn });
type Props = {
  h: Archive;
  memory: ReturnType<typeof useMemory>;
  context?: Meeting;
  open: (hit: Hit) => void;
  configure: () => void;
};
export function Memory({ h, memory, context, open, configure }: Props) {
  const a = h.assistant;
  const links = (h.live ? a.session?.plan.links : context?.data.links) ?? [];
  const suggestions = useSuggestions(
    h.items,
    context && !h.live
      ? [
          context.data.title,
          ...(context.data.tags || []),
          context.data.segments
            .slice(0, 3)
            .map((x) => x.text)
            .join(' '),
        ].join(' ')
      : '',
    context?.id,
  );
  const [chat, switchTab] = useState(!!context);
  const [related, restrict] = useState(!!links.length);
  const [chosen, choose] = useState(a.provider?.id || a.providers[0]?.id || '');
  const p = a.providers.find((p) => p.id === chosen);
  const [model, change] = useState(p?.model || '');
  const [permission, permit] = useState('');
  const [sharing, setSharing] = useState(false);
  const [settings, toggleSettings] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const [q, query] = useState(''),
    [question, type] = useState('');
  const [from, start] = useState(''),
    [to, end] = useState(''),
    [speaker, name] = useState(''),
    [tag, label] = useState('');
  const [hits, show] = useState<Hit[]>([]),
    [turns, save] = useState<Turn[]>([]);
  const [busy, wait] = useState(false),
    [loading, loadingSet] = useState(false),
    [error, report] = useState('');
  const [streaming, stream] = useState('');
  const [log, progress] = useState<string[]>([]);
  const controller = useRef<AbortController | null>(null);
  const feed = useRef<HTMLDivElement>(null);
  const [confirm, ask] = useState('');
  const [preview, inspect] = useState<Hit>();
  const allowed = h.items
    .filter(
      (m) =>
        included(m) &&
        m.id !== context?.id &&
        (!related || links.includes(m.id)),
    )
    .map((m) => m.id);
  const key = allowed.join(',');
  const scope = (context?.id || 'global') + (related ? '/related' : '/all');
  const destination = JSON.stringify([
    scope,
    key,
    p?.id,
    p?.base,
    model.trim(),
  ]);
  const ok = permission === destination;
  const canAsk =
    !!p && !!allowed.length && !!model.trim() && !!question.trim() && !busy;
  const cancel = tr('Vazgeç', 'Cancel');
  const manage = tr('Arşivi yönet', 'Manage archive');
  const meetingCount =
    allowed.length +
    ' ' +
    tr('toplantı', allowed.length === 1 ? 'meeting' : 'meetings');
  function dismiss() {
    ask('');
    toggleSettings(false);
    setSharing(false);
  }
  useEffect(() => {
    dismiss();
  }, [chat, destination]);
  useEffect(() => {
    const box = input.current;
    if (box) {
      box.style.height = 'auto';
      box.style.height = box.scrollHeight + 'px';
    }
  }, [question, chat, busy, memory.paused]);
  useEffect(
    () => () => {
      controller.current?.abort();
    },
    [],
  );
  useEffect(() => {
    let stale = false;
    save([]);
    permit('');
    void history(scope)
      .then((rows) => {
        if (!stale) save(rows);
      })
      .catch((e) => {
        if (!stale) report(errorMessage(e));
      });
    return () => {
      stale = true;
    };
  }, [scope]);
  useEffect(() => {
    permit('');
  }, [key, p?.base]);
  useEffect(() => {
    if (feed.current && chat)
      feed.current.scrollTop = feed.current.scrollHeight;
  }, [turns, log, chat, streaming]);
  useEffect(() => {
    show([]);
    report('');
    inspect(undefined);
    loadingSet(false);
    if (chat || !q.trim() || memory.paused) return;
    let stale = false;
    loadingSet(true);
    const timer = setTimeout(() => {
      void lookup(allowed, 'semantic_search', {
        query: q.trim(),
        from,
        to,
        speaker,
        tag,
        limit: 30,
      })
        .then((rows) => {
          if (!stale) show(rows);
        })
        .catch(() => {
          if (!stale)
            report(tr('Yerel arama başarısız.', 'Local search failed.'));
        })
        .finally(() => {
          if (!stale) loadingSet(false);
        });
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [chat, q, key, from, to, speaker, tag, memory.status]);
  async function run(approved = false) {
    if (!canAsk || !p || controller.current) return;
    if (!ok && !approved) {
      dismiss();
      setSharing(true);
      return;
    }
    if (approved) permit(destination);
    dismiss();
    const ctrl = new AbortController();
    controller.current = ctrl;
    wait(true);
    report('');
    progress([]);
    inspect(undefined);
    const timeout = setTimeout(() => ctrl.abort('timeout'), 180000);
    const session = h.live ? a.session : undefined;
    const current =
      context && session
        ? {
            ...context,
            snapshot: session.snapshot,
            data: { ...context.data, segments: session.recent(context) },
          }
        : context;
    try {
      const turn = await research({
        provider: { ...p, model: model.trim() },
        current,
        previous: turns,
        allowed,
        question: question.trim(),
        signal: ctrl.signal,
        progress,
        stream,
      });
      ctrl.signal.throwIfAborted();
      save([...turns, turn]);
      type('');
      try {
        save(await history(scope, 'append', turn));
      } catch {
        report(
          tr('Yanıt geçmişe kaydedilemedi.', 'Could not save this answer.'),
        );
      }
    } catch (e) {
      report(
        ctrl.signal.aborted
          ? ctrl.signal.reason === 'timeout'
            ? tr('Süre doldu.', 'Timed out.')
            : tr('Durduruldu.', 'Stopped.')
          : String(e).includes('TOOL_REQUEST_REJECTED')
            ? tr(
                'Sağlayıcı araç isteğini reddetti. Araç destekleyen bir model seç.',
                'Provider rejected tools. Choose a tool-capable model.',
              )
            : errorMessage(e),
      );
    } finally {
      clearTimeout(timeout);
      wait(false);
      controller.current = null;
    }
  }
  const source = (s: Hit) => {
    if (h.live) inspect(s);
    else open(s);
  };
  const title = (s: Hit) =>
    s.title +
    ' · ' +
    new Date(s.date).toLocaleDateString(locale()) +
    (s.index >= 0 ? ' · ' + time(s.at) : '');
  const statuses: Record<string, string> = {
    working: tr(
      'Dizin hazırlanıyor · Sonuçlar eksik olabilir',
      'Indexing · Results may be partial',
    ),
    busy: tr('Dizin güncellemesi bekliyor', 'Index updates paused'),
    failed: tr('Dizin hatası · Yeniden oluştur', 'Index failed · Rebuild'),
    ready: tr('Yerel dizin hazır', 'Local index ready'),
    off: tr('Dizin kapalı', 'Index disabled'),
  };
  return (
    <section className="memory">
      <div className="memoryTabs">
        {!context && (
          <button
            aria-pressed={!chat}
            disabled={busy}
            onClick={() => switchTab(false)}
          >
            <Search />
            {tr('Anlamsal arama', 'Semantic search')}
          </button>
        )}
        <button aria-pressed={chat} onClick={() => switchTab(true)}>
          <MessagesSquare />
          {context
            ? tr('Geçmiş toplantılara sor', 'Ask past meetings')
            : tr('Arşive sor', 'Ask the archive')}
        </button>
        <small
          role="status"
          className={'memoryStatus ' + memory.status}
          title={statuses[memory.status]}
        >
          {memory.status === 'ready'
            ? tr('Dizin hazır', 'Index ready')
            : statuses[memory.status]}{' '}
          · {meetingCount}
        </small>
        <button
          className="memoryManage"
          aria-label={manage}
          title={manage}
          aria-expanded={settings}
          disabled={busy}
          onClick={() => {
            dismiss();
            toggleSettings(!settings);
          }}
        >
          <Settings2 />
        </button>
      </div>
      {settings && (
        <div className="memoryManagePanel">
          {confirm ? (
            <>
              <span>
                {confirm === 'history'
                  ? tr(
                      'Bu sohbetin tüm mesajları silinsin mi?',
                      'Delete all messages in this chat?',
                    )
                  : confirm === 'off'
                    ? tr(
                        'Arama dizini silinecek. Toplantılar ve sohbetler korunacak.',
                        'Remove the index? Meetings and chats will be kept.',
                      )
                    : tr(
                        'Tüm toplantılar yeniden dizine eklensin mi?',
                        'Rebuild the search index for all included meetings?',
                      )}
              </span>
              <button onClick={() => ask('')}>{cancel}</button>
              <button
                className="danger"
                onClick={() => {
                  if (confirm === 'history')
                    void history(scope, 'clear')
                      .then((rows) => {
                        save(rows);
                        inspect(undefined);
                      })
                      .catch((e) => report(errorMessage(e)));
                  else void memory.reset(confirm === 'off');
                  dismiss();
                }}
              >
                {confirm === 'history'
                  ? tr('Sohbeti sil', 'Delete chat')
                  : confirm === 'off'
                    ? tr('Dizini sil ve kapat', 'Clear and disable')
                    : tr('Yeniden oluştur', 'Rebuild')}
              </button>
            </>
          ) : (
            <>
              {!memory.paused && (
                <>
                  <button onClick={() => ask('reset')}>
                    <RotateCcw />
                    {tr('Dizini yeniden oluştur', 'Rebuild index')}
                  </button>
                  <button className="danger" onClick={() => ask('off')}>
                    {tr('Dizini temizle ve kapat', 'Clear and disable index')}
                  </button>
                </>
              )}
              {chat && turns.length > 0 && (
                <button className="danger" onClick={() => ask('history')}>
                  <Trash2 />
                  {tr('Sohbeti sil', 'Clear chat')}
                </button>
              )}
              <button onClick={dismiss}>{tr('Kapat', 'Close')}</button>
            </>
          )}
        </div>
      )}
      {memory.paused && (
        <div className="memoryEmpty">
          <Database />
          <h2>{tr('Arşiv araması kapalı', 'Archive search is off')}</h2>
          <button className="primary" onClick={() => void memory.reset(false)}>
            {tr('Yerel dizini aç', 'Enable local index')}
          </button>
        </div>
      )}
      {!memory.paused &&
        (!chat ? (
          <>
            <input
              autoFocus
              type="search"
              maxLength={350}
              value={q}
              onChange={(e) => query(e.target.value)}
              placeholder={tr(
                'Konu, ifade veya kişi ara…',
                'Search topics, phrases or people…',
              )}
            />
            <div className="memoryFilters">
              <input
                type="date"
                aria-label={tr('Başlangıç', 'From')}
                value={from}
                onChange={(e) => start(e.target.value)}
              />
              <input
                type="date"
                aria-label={tr('Bitiş', 'To')}
                value={to}
                onChange={(e) => end(e.target.value)}
              />
              <input
                placeholder={tr('Konuşmacı', 'Speaker')}
                value={speaker}
                onChange={(e) => name(e.target.value)}
              />
              <input
                placeholder={tr('Etiket', 'Tag')}
                value={tag}
                onChange={(e) => label(e.target.value)}
              />
            </div>
            <div className="memoryFeed">
              {!q.trim() ? (
                <p>
                  {tr(
                    'Başlık, etiket, konuşmalar, notlar ve analizler cihazında aranır. LLM gerekmez.',
                    'Search titles, tags, transcripts, notes and analyses on this device. No LLM needed.',
                  )}
                </p>
              ) : loading ? (
                '…'
              ) : !hits.length ? (
                tr('Sonuç bulunamadı.', 'No results.')
              ) : (
                hits.map((s, i) => (
                  <button
                    className="memoryResult"
                    key={i}
                    onClick={() => source(s)}
                  >
                    <strong>
                      {title(s)} <ArrowUpRight />
                    </strong>
                    <small>
                      {s.speaker ||
                        (
                          {
                            meeting: tr(
                              'Başlık ve etiketler',
                              'Title and tags',
                            ),
                            notes: tr('Notlar', 'Notes'),
                            snapshot: tr('Analiz', 'Analysis'),
                          } as Record<string, string>
                        )[s.kind]}
                    </small>
                    <span>{s.text}</span>
                  </button>
                ))
              )}
            </div>
          </>
        ) : !p ? (
          <button onClick={configure}>
            {tr('Ayarlardan sağlayıcı ekle', 'Add a provider in Settings')}
          </button>
        ) : (
          <>
            <div className="memoryFilters memoryProvider">
              <label>
                {tr('Sağlayıcı', 'Provider')}
                <span className="memorySelect">
                  <select
                    disabled={busy}
                    value={chosen}
                    onChange={(e) => {
                      choose(e.target.value);
                      change(
                        a.providers.find((x) => x.id === e.target.value)
                          ?.model || '',
                      );
                      permit('');
                    }}
                  >
                    {a.providers.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                  <ChevronDown />
                </span>
              </label>
              <label>
                Model
                <input
                  disabled={busy}
                  aria-label="Model"
                  value={model}
                  onChange={(e) => {
                    change(e.target.value);
                    permit('');
                  }}
                />
              </label>
              {context && (
                <label>
                  {tr('Kapsam', 'Scope')}
                  <span className="memorySelect">
                    <select
                      disabled={busy}
                      value={related ? 'links' : 'all'}
                      onChange={(e) => restrict(e.target.value === 'links')}
                    >
                      <option value="all">
                        {tr('Tüm geçmiş', 'All past meetings')}
                      </option>
                      <option value="links" disabled={!links.length}>
                        {tr('İlişkili toplantılar', 'Linked meetings')}
                      </option>
                    </select>
                    <ChevronDown />
                  </span>
                </label>
              )}
            </div>
            {context && !h.live && (
              <details className="memoryLinks">
                <summary>
                  {tr('İlişkili toplantıları düzenle', 'Edit linked meetings')}{' '}
                  · {links.length}
                </summary>
                {h.items
                  .filter((m) => included(m) && m.id !== context.id)
                  .sort(
                    (x, y) =>
                      Number(suggestions.includes(y.id)) -
                      Number(suggestions.includes(x.id)),
                  )
                  .map((m) => (
                    <button
                      key={m.id}
                      disabled={busy || h.locked}
                      aria-pressed={links.includes(m.id)}
                      onClick={() => {
                        const next = links.includes(m.id)
                          ? links.filter((id) => id !== m.id)
                          : links.concat(m.id);
                        permit('');
                        if (!next.length) restrict(false);
                        void h.edit({ links: next });
                      }}
                    >
                      {links.includes(m.id) ? '✓ ' : ''}
                      {suggestions.includes(m.id)
                        ? tr('Öneri · ', 'Suggested · ')
                        : ''}
                      {m.data.title} ·{' '}
                      {new Date(m.data.createdAt).toLocaleDateString(locale())}
                    </button>
                  ))}
              </details>
            )}
            <div
              ref={feed}
              className="memoryFeed memoryChat"
              aria-live="polite"
            >
              {!turns.length && !busy && (
                <div className="memoryEmpty">
                  <span className="memoryMark">
                    <Sparkles size={23} />
                  </span>
                  <h2>
                    {!allowed.length
                      ? tr(
                          'Bu kapsamda toplantı yok',
                          'No meetings in this scope',
                        )
                      : tr(
                          'Toplantılarında neyi arıyorsun?',
                          'What would you like to find?',
                        )}
                  </h2>
                  {allowed.length > 0 ? (
                    <>
                      <p>
                        {tr(
                          'Kararları, açık işleri ve önceki görüşmeleri kaynaklarıyla incele.',
                          'Explore decisions, open tasks and past discussions with sources.',
                        )}
                      </p>
                      <div className="memoryExamples">
                        {[
                          context
                            ? tr(
                                'Bu konuyu daha önce ele aldık mı?',
                                'Have we discussed this before?',
                              )
                            : tr(
                                'Son toplantıda hangi kararları aldık?',
                                'What did we decide in the last meeting?',
                              ),
                          tr(
                            'Hangi işler hâlâ açık?',
                            'Which tasks are still open?',
                          ),
                        ].map((x) => (
                          <button
                            key={x}
                            onClick={() => {
                              dismiss();
                              type(x);
                              input.current?.focus();
                            }}
                          >
                            {x}
                            <ArrowUpRight />
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <p>
                      {related
                        ? tr(
                            'Kapsamı genişlet veya toplantı ilişkilendir.',
                            'Widen the scope or link a meeting.',
                          )
                        : tr(
                            'Tamamlanmış bir toplantıyı arşive dahil et.',
                            'Include a completed meeting in the archive.',
                          )}
                    </p>
                  )}
                </div>
              )}
              {turns.map((t, i) => (
                <div className="memoryTurn" key={i}>
                  <strong>{t.question}</strong>
                  <ChatAnswer
                    text={toolMarkup(t.answer) ? toolFailure() : t.answer}
                    cite={(id) =>
                      t.sources[id - 1] ? (
                        <button
                          className="memoryCite"
                          title={title(t.sources[id - 1])}
                          onClick={() => source(t.sources[id - 1])}
                        >
                          S{id}
                        </button>
                      ) : null
                    }
                  />
                  <details>
                    <summary>
                      {t.sources.length} {tr('kaynak', 'sources')} · {t.model} ·{' '}
                      {t.seconds} s{' '}
                      {t.tokens ? ' · ' + t.tokens + ' tokens' : ''}
                    </summary>
                    {t.log.map((x, k) => (
                      <small key={k}>{x}</small>
                    ))}
                    {t.sources.map((s, k) => (
                      <button
                        className="memoryResult"
                        key={k}
                        onClick={() => source(s)}
                      >
                        <strong>
                          S{k + 1} · {title(s)}
                        </strong>
                        {s.speaker} {s.text}
                      </button>
                    ))}
                  </details>
                </div>
              ))}
              {streaming && <div className="bubble">{streaming}</div>}
              {busy && !streaming && (
                <div role="status">
                  {tr('Araştırılıyor…', 'Researching…')}
                  {log.map((x, i) => (
                    <small key={i}>{x}</small>
                  ))}
                </div>
              )}
            </div>
            {preview && (
              <div className="memoryPreview">
                <button onClick={() => inspect(undefined)}>×</button>
                <b>{title(preview)}</b> {preview.text}
              </div>
            )}
            {sharing && (
              <div
                className="memorySharing"
                role="group"
                aria-label={tr('Paylaşım onayı', 'Sharing permission')}
              >
                <ShieldCheck />
                <div>
                  <b>
                    {tr(
                      'Bu sohbet için paylaşımı onayla',
                      'Confirm sharing for this chat',
                    )}
                  </b>
                  <p>
                    {tr(
                      'Sorun, son mesajlar, mevcut bağlam ve seçili kapsamdaki arama sonuçları bu adrese gönderilecek.',
                      'Your question, recent messages, current context and in-scope tool results will be sent to this endpoint.',
                    )}
                  </p>
                  <code>{p.base}</code>
                </div>
                <button onClick={() => setSharing(false)}>{cancel}</button>
                <button
                  disabled={!canAsk}
                  className="primary"
                  onClick={() => void run(true)}
                >
                  {tr('Onayla ve gönder', 'Allow and send')}
                </button>
              </div>
            )}
            <form
              className="memoryComposer"
              onSubmit={(e) => {
                e.preventDefault();
                void run();
              }}
            >
              <textarea
                ref={input}
                rows={1}
                aria-label={tr('Sorun', 'Your question')}
                onKeyDown={(e) => {
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    if (!sharing) void run();
                  }
                }}
                maxLength={2400}
                disabled={busy}
                value={question}
                onChange={(e) => {
                  setSharing(false);
                  type(e.target.value);
                }}
                placeholder={
                  context
                    ? tr(
                        'Bu konuyu daha önce görüştük mü?',
                        'Have we discussed this before?',
                      )
                    : tr(
                        'Hangi toplantıda ne karar aldık?',
                        'What did we decide and when?',
                      )
                }
              />
              {busy ? (
                <button
                  type="button"
                  onClick={() => controller.current?.abort()}
                >
                  {tr('Durdur', 'Stop')}
                </button>
              ) : (
                <button
                  type="submit"
                  className="primary"
                  disabled={!canAsk || sharing}
                >
                  <Send />
                  {tr('Sor', 'Ask')}
                </button>
              )}
            </form>
            <div className="memoryHint">
              <span>
                <ShieldCheck />
                {!model.trim()
                  ? tr('Model adını gir.', 'Enter a model name.')
                  : ok
                    ? tr('Paylaşım açık', 'Sharing enabled') + ' · ' + p.name
                    : tr(
                        'İlk gönderimde onayın istenir.',
                        'You’ll confirm sharing before sending.',
                      )}
              </span>
              <span>
                {tr(
                  'Araç çağrısı destekleyen model gerekir',
                  'Requires a tool-capable model',
                )}{' '}
                ·{' '}
                {tr(
                  'Shift + Enter ile yeni satır',
                  'Shift + Enter for a new line',
                )}
              </span>
            </div>
          </>
        ))}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
