import { ChatComposer, useChatScroll } from './ChatComposer';
import { msg, locale } from '../i18n';
import { ChatAnswer } from './ChatAnswer';
import { ResizablePanel } from './ResizablePanel';
import { useState } from 'react';
import {
  Sparkles,
  ChevronRight,
  Pause,
  Play,
  RefreshCw,
  X,
  Check,
  PanelRightClose,
  Clock3,
} from 'lucide-react';
import type { Assistant } from '../hooks/useAssistant';
import type { Meeting } from '../types';
import {
  defaults,
  labels,
  preferences,
  type Group,
  type Snapshot,
} from '../services/assistant';
import { formatMsToShortTime as time } from '../utils/exportTranscript';
import { OutputLanguage } from './OutputLanguage';
import './assistant.css';

import { ResearchButton, useSuggestions } from './Memory';
import { tr } from '../services/memory';
type Options = { title?: string; a: Assistant; items: Meeting[] };
function Interval({ value, set }: { value: number; set: (v: number) => void }) {
  return (
    <label>
      {msg('Analiz sıklığı')}
      <select value={value} onChange={(e) => set(+e.target.value)}>
        {[30, 60, 120, 0].map((i) => (
          <option key={i} value={i}>
            {i ? i + msg(' saniye') : msg('Yalnızca manuel')}
          </option>
        ))}
      </select>
    </label>
  );
}
function ProviderPicker({
  a,
  value,
  set,
}: {
  a: Assistant;
  value: string;
  set: (id: string) => void;
}) {
  return (
    <label>
      {msg('Sağlayıcı')}
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="" disabled>
          {msg('Sağlayıcı seç')}
        </option>
        {a.providers.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} · {p.model}
          </option>
        ))}
      </select>
    </label>
  );
}
export function AssistantSettings({
  a,
  configure,
}: {
  a: Assistant;
  configure: () => void;
}) {
  const [form, edit] = useState(preferences);
  const [saved, mark] = useState(false);
  const set = (patch: Partial<typeof form>) => {
    edit({ ...form, ...patch });
    mark(false);
  };
  const provider =
    a.providers.find((p) => p.id === form.providerId) ??
    (!form.providerId ? a.providers[0] : undefined);
  return (
    <>
      {!a.providers.length ? (
        <button onClick={configure}>
          {msg('Önce bir LLM sağlayıcısı ekle')} <ChevronRight />
        </button>
      ) : (
        <ProviderPicker
          a={a}
          value={provider?.id || ''}
          set={(providerId) => set({ providerId })}
        />
      )}
      <div className="row intervalRow">
        <Interval value={form.interval} set={(interval) => set({ interval })} />
        <OutputLanguage target="live" />
      </div>
      <button
        className="toggle"
        role="switch"
        aria-checked={form.auto}
        onClick={() => set({ auto: !form.auto })}
      >
        <span>
          {msg('Yeni toplantılarda otomatik etkinleştir')}
          <small>
            {msg(
              'Konuşma metni seçilen sağlayıcıya gönderilir. Ses paylaşılmaz.',
            )}
          </small>
        </span>
        <i />
      </button>
      <label>
        {msg('Sistem talimatı')}
        <textarea
          rows={5}
          value={form.prompt}
          onChange={(e) => set({ prompt: e.target.value })}
        />
      </label>
      <div className="row">
        <button onClick={() => set({ prompt: defaults.prompt })}>
          {msg('Varsayılana dön')}
        </button>
        <button
          className="primary"
          disabled={!form.prompt.trim() || (!provider && form.auto)}
          onClick={() => {
            const prefs = { ...form, providerId: provider?.id || '' };
            localStorage.setItem('liveAssistant', JSON.stringify(prefs));
            a.change({ ...prefs, enabled: prefs.auto });
            mark(true);
          }}
        >
          {msg('Ayarları kaydet')}
        </button>
      </div>
      {saved && <p role="status">{msg('Asistan ayarları kaydedildi.')}</p>}
    </>
  );
}

export function PlanFields({ a, items, title }: Options) {
  const { plan, change } = a;
  const [query, search] = useState('');
  const suggested = useSuggestions(
    items,
    [title, plan.objective].filter(Boolean).join(' '),
  );
  const sources = items.filter(
    (m) =>
      !m.data.memoryOff &&
      !m.deletionPending &&
      !m.interrupted &&
      !a.saving.includes(m.id),
  );
  const toggle = (id: string) =>
    change({
      links: plan.links.includes(id)
        ? plan.links.filter((k) => k !== id)
        : [...plan.links, id],
    });
  return (
    <div
      className="planFields"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.target instanceof HTMLInputElement)
          e.preventDefault();
      }}
    >
      <div className="row">
        <ProviderPicker
          a={a}
          value={a.provider?.id || ''}
          set={(providerId) => change({ providerId })}
        />
        <Interval
          value={plan.interval}
          set={(interval) => change({ interval })}
        />
      </div>
      <div className="row">
        <label>
          {msg('Toplantı amacı')}
          <input
            placeholder={msg('İsteğe bağlı')}
            value={plan.objective}
            onChange={(e) => change({ objective: e.target.value })}
          />
        </label>
        <label>
          {msg('Planlanan süre')}
          <select
            value={plan.minutes}
            onChange={(e) => change({ minutes: +e.target.value })}
          >
            {[0, 15, 30, 45, 60, 90, 120].map((n) => (
              <option key={n} value={n}>
                {n ? n + msg(' dakika') : msg('Belirsiz')}
              </option>
            ))}
          </select>
        </label>
      </div>
      {sources.length > 0 && (
        <details>
          <summary>
            {msg('Geçmiş toplantı ilişkilendir ·')} {plan.links.length}{' '}
            {msg('seçili')}
          </summary>
          <input
            aria-label={msg('Geçmiş toplantı ara')}
            placeholder={msg('Toplantı ara')}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <small>
            {tr(
              'Analizi olmayan kayıtlar yalnızca arşiv sohbetinde kullanılır.',
              'Meetings without analysis are available only in archive chat.',
            )}
          </small>
          <div className="sourceList">
            {sources
              .sort(
                (a, b) =>
                  Number(suggested.includes(b.id)) -
                  Number(suggested.includes(a.id)),
              )
              .filter((m) =>
                m.data.title
                  .toLocaleLowerCase(locale())
                  .includes(query.toLocaleLowerCase(locale())),
              )
              .map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={plan.links.includes(m.id)}
                  onClick={() => toggle(m.id)}
                >
                  <span>
                    {suggested.includes(m.id) && tr('Öneri · ', 'Suggested · ')}
                    {m.data.title}
                    <small>
                      {new Date(m.data.createdAt).toLocaleDateString(locale())}{' '}
                      ·{' '}
                      {m.snapshot ? (
                        <>
                          {m.snapshot.decisions.length} {msg('karar ·')}{' '}
                          {m.snapshot!.actions.filter((x) => !x.done).length}{' '}
                          {msg('açık iş')}
                        </>
                      ) : (
                        tr('Yalnızca arşiv sohbeti', 'Archive chat only')
                      )}
                    </small>
                  </span>
                  {plan.links.includes(m.id) && <Check />}
                </button>
              ))}
          </div>
        </details>
      )}
      <small>
        {a.provider?.base}{' '}
        {msg(
          '· Bu toplantının kesinleşen metni ve seçili geçmiş analizler paylaşılır. Ses ve eski transkriptler gönderilmez. İstekler ücretli olabilir.',
        )}
        {plan.interval === 0
          ? msg(' Otomatik analiz yapılmaz.')
          : msg(
              ' Toplantı bitince yeni konuşmalar için son bir analiz yapılır.',
            )}
      </small>
    </div>
  );
}
export function AssistantSetup({
  title,
  a,
  items,
  configure,
}: Options & { configure: () => void }) {
  return (
    <div className="assistantSetup">
      <button
        type="button"
        className="toggle"
        role="switch"
        aria-checked={a.plan.enabled}
        onClick={() => a.change({ enabled: !a.plan.enabled })}
      >
        <Sparkles />
        <span>
          {msg('Canlı Asistan')}
          <small>
            {a.plan.enabled
              ? msg('Toplantıda önerileri ve açık konuları takip et')
              : msg('İsteğe bağlı · LLM ile canlı analiz')}
          </small>
        </span>
        <i />
      </button>
      {a.plan.enabled &&
        (a.providers.length ? (
          <PlanFields title={title} a={a} items={items} />
        ) : (
          <button type="button" onClick={configure}>
            {msg('Ayarlardan sağlayıcı ekle')} <ChevronRight />
          </button>
        ))}
    </div>
  );
}

const overview: Group[] = [
  'questions',
  'clarifications',
  'goals',
  'risks',
  'contradictions',
  'carry',
  'topics',
];
const decisions: Group[] = ['pending', 'decisions', 'actions'];
const usage = (tokens: number, estimated: boolean) =>
  tokens
    ? (estimated ? '≈ ' : '') + tokens.toLocaleString(locale()) + msg(' token')
    : '';
export function AnalysisView({
  snapshot,
  tab,
  jump,
  hide,
}: {
  snapshot: Snapshot;
  tab: number;
  jump: (ms: number) => void;
  hide?: (s: string) => void;
}) {
  const s = snapshot;
  return (
    <>
      {!tab && (
        <>
          {s.closing && (
            <section className="wrapUp">
              <strong>{msg('Kapanış özeti')}</strong>
              <p>{s.closing}</p>
            </section>
          )}
          <section>
            <small>{msg('Şu ana kadar')}</small>
            <h3>{s.topic}</h3>
            <p>{s.summary}</p>
          </section>
          {s.objective && (
            <section>
              <small>{msg('Toplantı amacı')}</small>
              <p>{s.objective}</p>
            </section>
          )}
        </>
      )}
      {(tab ? decisions : overview).map((k) =>
        s[k].length ? (
          <section key={k} className={'group-' + k}>
            <h3>
              {labels[k]}{' '}
              <small>
                {k === 'goals' ? s[k].filter((p) => p.done).length + '/' : ''}
                {s[k].length}
              </small>
            </h3>
            {s[k].map((p) => (
              <div className="insight" key={p.text}>
                <div>
                  {p.done && <Check />}
                  {p.text}
                  {(p.owner || p.due) && (
                    <small>
                      {[p.owner, p.due].filter(Boolean).join(' · ')}
                    </small>
                  )}
                  {p.at != null && (
                    <button
                      className="refTime"
                      title={msg('Transkripte git')}
                      onClick={() => jump(p.at!)}
                    >
                      {time(p.at)}
                    </button>
                  )}
                </div>
                {hide &&
                  [
                    'questions',
                    'clarifications',
                    'risks',
                    'contradictions',
                  ].includes(k) && (
                    <button
                      title={msg('Öneriyi gizle')}
                      aria-label={msg('Öneriyi gizle')}
                      onClick={() => hide(p.text)}
                    >
                      <X />
                    </button>
                  )}
              </div>
            ))}
          </section>
        ) : null,
      )}
      {tab === 1 && !decisions.some((k) => s[k].length) && (
        <p>{msg('Henüz bir karar veya aksiyon saptanmadı.')}</p>
      )}
      {!tab && s.references.length > 0 && (
        <section>
          <h3>{msg('İlgili toplantılar')}</h3>
          {s.references.map((r, i) => (
            <p key={i}>
              {r.title} · {new Date(r.date).toLocaleDateString(locale())}
            </p>
          ))}
        </section>
      )}
    </>
  );
}

export function Tabs({
  tab,
  select,
  live,
}: {
  tab: number;
  select: (i: number) => void;
  live: boolean;
}) {
  return (
    <div className="assistTabs">
      {[
        msg('Genel bakış'),
        msg('Kararlar'),
        ...(live ? [msg('Asistana sor')] : []),
      ].map((t, i) => (
        <button key={t} aria-pressed={tab === i} onClick={() => select(i)}>
          {t}
        </button>
      ))}
    </div>
  );
}
export function AssistantPanel({
  research,
  a,
  m,
  jump,
}: {
  a: Assistant;
  m: Meeting;
  research: () => void;
  jump: (ms: number) => void;
}) {
  const s = a.session!;
  const [question, type] = useState('');
  const [confirm, ask] = useState(false);
  const scroll = useChatScroll(
    a.tab === 2,
    String(a.tab),
    s.streaming,
    s.chat.length,
  );
  const snap = s.snapshot;
  const left = s.plan.minutes * 60000 - m.data.durationMs;
  const near = !!s.plan.minutes && left <= 300000;
  const blocked = !!s.busy || !s.active;
  const run = (mode: 'manual' | 'closing') => {
    a.setTab(0);
    void s.run(m, mode);
  };
  return (
    <ResizablePanel>
      <div className="panelHead">
        <div className="row">
          <Sparkles />
          <strong>{msg('Canlı Asistan')}</strong>
          <button
            title={msg('Paneli daralt')}
            aria-label={msg('Paneli daralt')}
            onClick={() => a.show(false)}
          >
            <PanelRightClose />
          </button>
        </div>
        <small title={s.provider.base}>
          {s.provider.name} · {s.provider.model} ·{' '}
          {new URL(s.provider.base).host}
        </small>
        <small role="status">
          {s.paused
            ? msg('Duraklatıldı')
            : s.busy
              ? s.busy +
                ' ' +
                Math.floor((Date.now() - s.startedAt) / 1000) +
                msg(' sn')
              : snap
                ? msg('Güncellendi · ') +
                  new Date(snap.generatedAt).toLocaleTimeString(locale())
                : msg('İlk analiz bekleniyor')}{' '}
          ·{' '}
          {s.plan.interval
            ? s.plan.interval + msg(' sn aralık')
            : msg('Manuel')}
          {!s.busy &&
            s.elapsed > 0 &&
            msg(' · Son istek ') +
              s.elapsed.toLocaleString(locale(), { maximumFractionDigits: 1 }) +
              msg(' sn')}
        </small>
      </div>
      <Tabs tab={a.tab} select={a.setTab} live />
      {a.tab === 2 && <ResearchButton open={research} disabled={blocked} />}
      {s.error && (
        <p className="message warning" role="alert">
          {s.error}
        </p>
      )}
      <div className="panelScroll" {...scroll.feed}>
        {a.tab === 2 ? (
          <>
            {!s.chat.length && (
              <p>
                {msg(
                  'Toplantıyla ilgili bir soru sor. Bu sohbet arşive kaydedilmez.',
                )}
              </p>
            )}
            {s.chat.map((c, i) => (
              <section key={i}>
                <div className="bubble">{c.question}</div>
                <ChatAnswer text={c.answer} />
              </section>
            ))}
            {s.streaming && <div className="bubble">{s.streaming}</div>}
          </>
        ) : (
          <>
            {a.tab === 0 && near && (
              <section className="wrapUp">
                <strong>
                  <Clock3 />{' '}
                  {left > 0
                    ? msg('Son ') + Math.ceil(left / 60000) + msg(' dakika')
                    : msg('Planlanan süre doldu')}
                </strong>
                <p>
                  {snap
                    ? snap.pending.length +
                      msg(' bekleyen karar · ') +
                      snap.actions.filter(
                        (p) => !p.done && (!p.owner || !p.due),
                      ).length +
                      msg(' eksik aksiyon')
                    : msg('Kapanış için son durumu kontrol et.')}
                </p>
              </section>
            )}
            {snap ? (
              <AnalysisView
                snapshot={snap}
                tab={a.tab}
                jump={jump}
                hide={(text) => s.hide(text)}
              />
            ) : (
              <section>
                <h3>
                  {!m.data.segments.length
                    ? msg('Konuşma bekleniyor')
                    : s.plan.interval
                      ? msg('Analiz yakında hazır olacak')
                      : msg('Manuel analiz')}
                </h3>
                <p>
                  {s.plan.objective ||
                    msg(
                      'Güncel özet, açık konular ve soru önerileri burada görünecek.',
                    )}
                </p>
              </section>
            )}
            {a.tab === 0 && (
              <button disabled={blocked} onClick={() => run('closing')}>
                <Clock3 />
                {msg('Kapanış özeti hazırla')}
              </button>
            )}
          </>
        )}
      </div>
      {a.tab === 2 && (
        <>
          {scroll.resume}
          <ChatComposer
            question={question}
            set={type}
            disabled={blocked}
            scope={[
              tr('Bu toplantı', 'This meeting'),
              s.referenceCount
                ? tr('İlgili analizler', 'Related analyses') +
                  ' · ' +
                  s.referenceCount
                : '',
              s.provider.name,
            ]
              .filter(Boolean)
              .join(' · ')}
            placeholder={msg('Toplantı hakkında sor…')}
            stop={s.chatting ? () => s.cancelChat() : undefined}
            send={async () => {
              const n = s.chat.length;
              await s.run(m, 'chat', question.trim());
              if (s.chat.length > n) type('');
            }}
          />
        </>
      )}
      <div className="panelFoot">
        <div className="row">
          <button onClick={() => s.pause(!s.paused)}>
            {s.paused ? <Play /> : <Pause />}
            {s.paused ? msg('Devam et') : msg('Duraklat')}
          </button>
          <button
            disabled={blocked}
            className="primary"
            onClick={() => run('manual')}
          >
            <RefreshCw />
            {msg('Şimdi güncelle')}
          </button>
        </div>
        <details
          className="panelOptions"
          onToggle={(e) => {
            if (!e.currentTarget.open) ask(false);
          }}
        >
          <summary>
            {tr(
              'Kullanım ve asistan seçenekleri',
              'Usage and assistant options',
            )}
          </summary>
          <div className="providerRow">
            <small>
              {usage(s.tokens, s.estimated) || msg('Henüz kullanım yok')}
            </small>
            <button
              className="red"
              onClick={() => {
                if (confirm) {
                  s.pause(false, true);
                  a.show(false);
                } else ask(true);
              }}
            >
              {confirm ? msg('Kapatmayı onayla') : msg('Asistanı kapat')}
            </button>
            {confirm && (
              <button onClick={() => ask(false)}>{msg('Vazgeç')}</button>
            )}
          </div>
        </details>
      </div>
    </ResizablePanel>
  );
}
