import { errorMessage, msg, locale } from '../i18n';
import { OutputLanguage } from './OutputLanguage';
import { outputLanguage } from '../services/outputLanguage';
import { llm, llmError } from '../services/llm';
import { tr } from '../services/memory';
import { ChatAnswer } from './ChatAnswer';
import { useState, useEffect, useRef, useDeferredValue } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Pencil, Plus, Trash2, NotebookText } from 'lucide-react';
import type { Meeting } from '../types';

type GenerationOptions = { effort: string; timeout: number; maxTokens: number };
const defaultGeneration = {
  context: 0,
  autoLive: true,
  live: { effort: 'profile', timeout: 120, maxTokens: 2048 },
  summary: { effort: 'auto', timeout: 300, maxTokens: 4096 },
};
type Generation = typeof defaultGeneration;
function GenerationFields({
  value,
  change,
}: {
  value: Generation;
  change: (g: Generation) => void;
}) {
  return (
    <details className="generation">
      <summary>{msg('Düşünme modu ve yanıt sınırları')}</summary>
      {(['live', 'summary'] as const).map((k) => {
        const current = value[k];
        const automatic =
          k === 'live' && (value.autoLive ?? current.maxTokens === 2048);
        function update(fields: Partial<GenerationOptions>) {
          change({ ...value, [k]: { ...current, ...fields } });
        }
        return (
          <div key={k}>
            <strong>
              {k === 'live'
                ? msg('Canlı Asistan ve bağlantı testi')
                : msg('Toplantı özeti')}
            </strong>
            <div className="generationRow">
              <label>
                {msg('Düşünme')}
                <select
                  value={current.effort}
                  onChange={(e) => update({ effort: e.target.value })}
                >
                  <option value="profile">
                    {tr('Model varsayılanı', 'Model preset')}
                  </option>
                  <option value="auto">{msg('Otomatik')}</option>
                  <option value="none">{msg('Kapalı')}</option>
                  <option value="low">{msg('Düşük')}</option>
                  <option value="medium">{msg('Orta')}</option>
                  <option value="high">{msg('Yüksek')}</option>
                </select>
              </label>
              <label>
                {msg('Zaman aşımı (sn)')}
                <input
                  type="number"
                  min={5}
                  max={1800}
                  required
                  value={current.timeout || ''}
                  onChange={(e) => update({ timeout: Number(e.target.value) })}
                />
              </label>
              <label>
                {k === 'live'
                  ? tr('Canlı çıktı üst sınırı', 'Live output ceiling')
                  : msg('En fazla token')}
                <input
                  type="number"
                  min={64}
                  max={131072}
                  required={k !== 'live'}
                  placeholder={msg('Otomatik')}
                  value={automatic ? '' : current.maxTokens || ''}
                  onChange={(e) => {
                    const maxTokens = Number(e.target.value);
                    if (k === 'summary') return update({ maxTokens });
                    change({
                      ...value,
                      autoLive: !maxTokens,
                      live: {
                        ...current,
                        maxTokens:
                          maxTokens || defaultGeneration.live.maxTokens,
                      },
                    });
                  }}
                />
              </label>
            </div>
          </div>
        );
      })}
      <p>
        {tr(
          'Canlı yanıt bütçesi bağlam kapasitesine ve istek boyutuna göre hesaplanır. İsteğe bağlı üst sınır için bir değer gir.',
          'Live replies use the available context after accounting for the request. Enter an optional output ceiling.',
        )}
      </p>
      <p>
        {msg(
          'Otomatik seçeneği düşünme düzeyini modele bırakır. Model bu ayarı desteklemiyorsa Otomatik seç. Çıktı sınırına düşünme tokenları da dahil olabilir.',
        )}
      </p>
      <label>
        {tr(
          'Model bağlam sınırı (token, boş ise otomatik)',
          'Model context limit (tokens, blank for automatic)',
        )}
        <input
          type="number"
          min={2048}
          max={262144}
          value={value.context || ''}
          placeholder={tr('Otomatik', 'Automatic')}
          onChange={(e) =>
            change({ ...value, context: Number(e.target.value) })
          }
        />
      </label>
      <button type="button" onClick={() => change(defaultGeneration)}>
        {msg('Varsayılanlara dön')}
      </button>
    </details>
  );
}
export type Provider = {
  generation: Generation;
  id: string;
  name: string;
  base: string;
  model: string;
  hasKey: boolean;
};
type Settings = {
  providers: Provider[];
  systemPrompt: string;
  defaultSystem: string;
  defaultUser: string;
};
type Note = NonNullable<Meeting['data']['notes']>;
const openAI = 'https://api.openai.com/v1';
const preset = {
  generation: defaultGeneration,
  name: 'OpenAI',
  model: 'gpt-4.1-mini',
  base: openAI,
  id: '',
  hasKey: false,
};
const custom = { ...preset, name: '', base: '', model: '' };

function useSettings() {
  const [data, set] = useState<Settings>();
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  async function run(action: () => Promise<void>) {
    wait(true);
    fail('');
    try {
      await action();
    } catch (e) {
      fail(errorMessage(e));
    } finally {
      wait(false);
    }
  }
  async function refresh() {
    set(await invoke<Settings>('note_settings'));
  }
  useEffect(() => {
    void run(refresh);
  }, []);
  return {
    data,
    run,
    refresh,
    resetError: () => fail(''),
    busy,
    error: error ? (
      <p className="message warning" role="alert">
        {error}
      </p>
    ) : null,
  };
}

export function NoteSettings({
  back,
  prompts,
}: {
  back?: () => void;
  prompts: boolean;
}) {
  const { data, run, refresh, busy, error, resetError } = useSettings();
  const [editing, edit] = useState<Provider>();
  const [removing, remove] = useState('');
  const [prompt, setPrompt] = useState<string>();
  const [status, notify] = useState('');
  const [key, setKey] = useState('');
  const [clear, setClear] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [manual, setManual] = useState(true);
  const [pending, setPending] = useState('');
  function resetConnection() {
    setModels([]);
    setManual(true);
    resetError();
    notify('');
  }
  function select(provider?: Provider) {
    resetConnection();
    edit(provider);
    setKey('');
    setClear(false);
    remove('');
    notify('');
  }
  if (!data) return error || <p>{msg('Yükleniyor…')}</p>;
  const system = prompt ?? data.systemPrompt;
  if (editing) {
    const cloud = editing.base === openAI;
    const { id, name, model, base } = editing;
    const input = {
      id: id || null,
      name,
      model,
      base,
      apiKey: clear ? null : key || null,
      removeKey: clear,
      generation: editing.generation,
    };
    const ready = !!base.trim() && (!cloud || editing.hasKey || !!key.trim());
    const selected = manual || models.includes(model) ? model : '';
    const check = (list: boolean, probe = false) =>
      run(async () => {
        notify('');
        setPending(
          list ? msg('Modeller alınıyor…') : msg('Model yanıtı bekleniyor…'),
        );
        try {
          if (list) {
            const ids = await invoke<string[]>('list_note_models', { input });
            setModels(ids);
            setManual(false);
          } else if (probe) {
            const r = await invoke<{
              tools: boolean;
              schema: boolean;
              stream: boolean;
              context: number;
            }>('llm_probe', { input }).catch((e) => {
              throw Error(llmError(e));
            });
            const mark = (supported: boolean) =>
              supported ? '✓' : tr('doğrulanamadı', 'unverified');
            notify(
              [
                tr('Araç çağrısı', 'Tool calls') + ' ' + mark(r.tools),
                'JSON ' + mark(r.schema),
                tr('Akış', 'Streaming') + ' ' + mark(r.stream),
                tr('Bağlam bütçesi', 'Context budget') + ' ' + r.context,
              ].join(' · '),
            );
          } else {
            await invoke('test_note_provider', { input }).catch((e) => {
              throw Error(llmError(e));
            });
            notify(msg('Bağlantı başarılı. ') + model + msg(' yanıt verdi.'));
          }
        } finally {
          setPending('');
        }
      });
    function updateModel(value: string) {
      edit({ ...editing!, model: value });
      notify('');
      resetError();
    }
    return (
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (busy || !selected.trim()) return;
          void run(async () => {
            await invoke('save_note_provider', { input });
            select();
            await refresh();
            notify(msg('Sağlayıcı kaydedildi.'));
          });
        }}
      >
        <fieldset disabled={busy} className="providerForm">
          <strong>
            {editing.id ? msg('Sağlayıcıyı düzenle') : msg('Sağlayıcı ekle')}
          </strong>
          {!editing.id && (
            <div className="row noteTabs">
              <button
                type="button"
                aria-pressed={cloud}
                onClick={() => select(preset)}
              >
                OpenAI
              </button>
              <button
                type="button"
                aria-pressed={!cloud}
                onClick={() => select(custom)}
              >
                {msg('OpenAI uyumlu')}
              </button>
            </div>
          )}
          <div className="row">
            <label>
              {msg('Sağlayıcı adı')}
              <input
                required
                value={name}
                onChange={(e) => edit({ ...editing, name: e.target.value })}
              />
            </label>
            <label>
              {msg('API adresi')}
              <input
                required
                type="url"
                readOnly={!!editing.id || cloud}
                placeholder="http://localhost:11434/v1"
                value={editing.base}
                onChange={(e) => {
                  resetConnection();
                  edit({ ...editing, base: e.target.value });
                }}
              />
            </label>
          </div>
          <p>
            {editing.id
              ? msg('Adres değişikliği için yeni sağlayıcı ekle.')
              : cloud
                ? msg('OpenAI API erişimi ve kullanım kredisi gerekir.')
                : msg(
                    'Chat Completions uyumlu bir HTTPS adresi gir. HTTP yalnızca bu Mac’teki sunucular için kullanılabilir.',
                  )}
          </p>
          <label>
            {msg('API anahtarı')}
            {!cloud && msg(' (isteğe bağlı)')}
            <input
              type="password"
              autoComplete="new-password"
              required={cloud && !editing.hasKey}
              disabled={clear}
              placeholder={
                editing.hasKey
                  ? msg('Boş bırakırsan mevcut anahtar korunur')
                  : ''
              }
              value={key}
              onChange={(e) => {
                resetConnection();
                setKey(e.target.value);
              }}
            />
          </label>
          <p>{msg('Anahtar yalnızca macOS Anahtar Zinciri’nde saklanır.')}</p>
          {!cloud && editing.hasKey && (
            <button
              type="button"
              aria-pressed={clear}
              onClick={() => {
                resetConnection();
                setClear(!clear);
              }}
            >
              {clear
                ? msg('Anahtarı kaldırmaktan vazgeç')
                : msg('Kaydederken anahtarı kaldır')}
            </button>
          )}
          <div className="providerRow">
            <strong>Model</strong>
            {!!models.length && (
              <button
                type="button"
                onClick={() => {
                  setManual(!manual);
                  notify('');
                  resetError();
                }}
              >
                {manual ? msg('Listeden seç') : msg('Elle gir')}
              </button>
            )}
            <button
              type="button"
              disabled={!ready || busy}
              onClick={() => check(true)}
            >
              {models.length ? msg('Listeyi yenile') : msg('Modelleri getir')}
            </button>
          </div>
          {manual ? (
            <input
              aria-label={msg('Model adı')}
              required
              value={model}
              placeholder={msg('Model adını elle gir')}
              onChange={(e) => updateModel(e.target.value)}
            />
          ) : (
            <select
              aria-label={msg('Model seç')}
              required
              value={selected}
              onChange={(e) => updateModel(e.target.value)}
            >
              <option value="" disabled>
                {models.length} {msg('model · Bir model seç')}
              </option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
          <GenerationFields
            value={editing.generation}
            change={(generation) => {
              edit({ ...editing, generation });
              resetError();
              notify('');
            }}
          />
          <p>
            {tr(
              'Bağlantı testi kısa bir mesaj gönderir. Yetenek testi araç çağrısı, JSON ve akışı ayrı isteklerle sınar. Toplantı verisi gönderilmez. Sağlayıcı ücret alabilir.',
              'The connection test sends one short message. The capability test checks tools, JSON and streaming separately. No meeting data is sent. Provider charges may apply.',
            )}
          </p>
          {error ||
            ((pending || status) && (
              <p className="noteInfo" role="status">
                {pending || status}
              </p>
            ))}
          <button
            type="button"
            disabled={busy || !ready || !selected.trim()}
            onClick={(e) => {
              if (e.currentTarget.form?.reportValidity())
                void check(false, true);
            }}
          >
            {tr('Model yeteneklerini test et', 'Test model capabilities')}
          </button>
          <div className="row">
            <button disabled={busy} type="button" onClick={() => select()}>
              {msg('Vazgeç')}
            </button>
            <button
              type="button"
              disabled={busy || !ready || !selected.trim()}
              onClick={(e) => {
                if (e.currentTarget.form?.reportValidity()) void check(false);
              }}
            >
              {msg('Bağlantıyı test et')}
            </button>
            <button className="primary" disabled={busy || !selected.trim()}>
              {msg('Sağlayıcıyı kaydet')}
            </button>
          </div>
        </fieldset>
      </form>
    );
  }
  return (
    <>
      {!prompts && (
        <>
          <div className="providerRow">
            <strong>{msg('LLM sağlayıcıları')}</strong>
            <button disabled={busy} onClick={() => select(preset)}>
              <Plus />
              {msg('Sağlayıcı ekle')}
            </button>
          </div>
          {!data.providers.length && (
            <p>
              {msg(
                'OpenAI veya kendi sunucunu ekleyerek tamamlanan toplantılardan not oluşturabilirsin.',
              )}
            </p>
          )}
          {data.providers.map((p) => (
            <div className="providerRow" key={p.id}>
              {removing === p.id ? (
                <>
                  <span>
                    {p.name}{' '}
                    {msg(
                      've varsa anahtarı silinsin mi? Kayıtlı notların korunur.',
                    )}
                  </span>
                  <button disabled={busy} onClick={() => remove('')}>
                    {msg('Vazgeç')}
                  </button>
                  <button
                    className="red"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await invoke('delete_note_provider', { id: p.id });
                        remove('');
                        await refresh();
                      })
                    }
                  >
                    {msg('Sil')}
                  </button>
                </>
              ) : (
                <>
                  <span>
                    <strong>{p.name}</strong> · {p.model}
                    <small>
                      {p.base} ·{' '}
                      {p.hasKey ? msg('Anahtar kayıtlı') : msg('Anahtarsız')}
                    </small>
                  </span>
                  <button
                    aria-label={p.name + msg(' düzenle')}
                    disabled={busy}
                    onClick={() => select(p)}
                  >
                    <Pencil />
                  </button>
                  <button
                    aria-label={p.name + msg(' sil')}
                    disabled={busy}
                    onClick={() => {
                      notify('');
                      remove(p.id);
                    }}
                  >
                    <Trash2 />
                  </button>
                </>
              )}
            </div>
          ))}
        </>
      )}
      {prompts && (
        <>
          <OutputLanguage target="notes" />
          <label>
            {msg('Sistem talimatı · Tüm sağlayıcılar')}
            <textarea
              rows={6}
              value={system}
              onChange={(e) => {
                setPrompt(e.target.value);
                notify('');
              }}
            />
          </label>
          <div className="row">
            <button
              onClick={() => {
                notify('');
                setPrompt(data.defaultSystem);
              }}
            >
              {msg('Varsayılana dön')}
            </button>
            <button
              className="primary"
              disabled={
                busy || !system.trim() || system.trim() === data.systemPrompt
              }
              onClick={() =>
                run(async () => {
                  await invoke('save_note_prompt', { prompt: system });
                  await refresh();
                  setPrompt(undefined);
                  notify(msg('Sistem talimatı kaydedildi.'));
                })
              }
            >
              {msg('Talimatı kaydet')}
            </button>
          </div>
        </>
      )}
      {error || (status && <p role="status">{status}</p>)}
      {back && <button onClick={back}>{msg('Toplantı notlarına dön')}</button>}
    </>
  );
}

export function NotePreview({
  text,
  busy = false,
  onChange,
}: {
  text: string;
  busy?: boolean;
  onChange?: (text: string) => void;
}) {
  const [editing, edit] = useState(false);
  const preview = useDeferredValue(text);
  return (
    <>
      {onChange && (
        <div
          className="noteTabs noteModes"
          role="group"
          aria-label={tr('Not görünümü', 'Note view')}
        >
          <button
            type="button"
            aria-pressed={!editing}
            onClick={() => edit(false)}
          >
            {tr('Önizleme', 'Preview')}
          </button>
          <button
            type="button"
            aria-pressed={editing}
            onClick={() => edit(true)}
          >
            <Pencil size={14} />
            {tr('Düzenle', 'Edit')}
          </button>
        </div>
      )}
      {editing && onChange ? (
        <textarea
          autoFocus
          aria-label={msg('Not taslağı')}
          rows={12}
          disabled={busy}
          value={text}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <div className="noteBody" tabIndex={0}>
          <ChatAnswer text={preview} />
        </div>
      )}
    </>
  );
}

export function MeetingNotes({
  meeting,
  requestClose,
  close,
  save,
  configure,
}: {
  meeting: Meeting;
  requestClose: React.MutableRefObject<(() => void) | null>;
  close: () => void;
  save: (note?: Note) => Promise<void>;
  configure: () => void;
}) {
  const { data, run, error, busy } = useSettings();
  const [partial, stream] = useState('');
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const saved = meeting.data.notes;
  const [compose, showForm] = useState(!saved);
  const [draft, setDraft] = useState<Note>();
  const [confirm, ask] = useState(false);
  const [id, choose] = useState('');
  const [input, change] = useState<string>();
  const provider =
    data?.providers.find((p) => p.id === id) ?? data?.providers[0];
  const prompt =
    input ??
    (locale() === 'en-US'
      ? 'Summarize this meeting in a few sentences. List confirmed decisions, action items and open questions under separate headings. Include owners and deadlines where known. Omit repetition and unrelated conversation.'
      : data?.defaultUser) ??
    '';
  const [leaving, leave] = useState(false);
  useEffect(() => {
    requestClose.current = () => {
      if (busy) return;
      if (!draft) return close();
      leave(true);
    };
    return () => {
      requestClose.current = null;
    };
  }, [busy, draft, close, requestClose]);
  function commit(exit: boolean) {
    if (!draft?.text.trim() || busy) return;
    void run(async () => {
      await save({ ...draft, text: draft.text.trim() });
      setDraft(undefined);
      showForm(false);
      leave(false);
      if (exit) close();
    });
  }
  if (draft && leaving)
    return (
      <>
        <h2>{tr('Taslak kaydedilsin mi?', 'Save your draft?')}</h2>
        <p>{meeting.data.title}</p>
        <p>
          {saved
            ? tr(
                'Kaydedersen mevcut toplantı notunun yerini alır.',
                'Saving replaces the current meeting notes.',
              )
            : tr(
                'Kaydetmeden çıkarsan bu taslak silinir.',
                'Leaving without saving discards your draft.',
              )}
        </p>
        {error}
        <div className="row">
          <button autoFocus disabled={busy} onClick={() => leave(false)}>
            {tr('Düzenlemeye dön', 'Keep editing')}
          </button>
          <button className="red" disabled={busy} onClick={close}>
            {tr('Taslağı sil', 'Discard draft')}
          </button>
          <button
            className="primary"
            disabled={busy || !draft.text.trim()}
            onClick={() => commit(true)}
          >
            {tr('Kaydet', 'Save')}
          </button>
        </div>
      </>
    );
  const note = draft ?? (!compose ? saved : undefined);
  return (
    <>
      <h2>
        {draft
          ? msg('Not önizlemesi')
          : compose
            ? msg('Toplantıyı özetle')
            : msg('Toplantı notları')}
      </h2>
      <p>{meeting.data.title}</p>
      {note ? (
        <>
          <p>
            {note.provider} · {note.model} ·{' '}
            {new Date(note.createdAt).toLocaleString(locale())}
          </p>
          {note.outdated && (
            <p>{msg('Bu nottan sonra transkript yenilendi.')}</p>
          )}
          {draft ? (
            <>
              <NotePreview
                text={draft.text}
                busy={busy}
                onChange={(text) => setDraft({ ...draft, text })}
              />
              <p>
                {msg(
                  'Kaydetmeden kapatırsan taslak silinir. Kaydetmeden önce kararları ve isimleri kontrol et.',
                )}
              </p>
              <div className="row">
                <button
                  disabled={busy}
                  onClick={() => {
                    setDraft(undefined);
                    showForm(!saved);
                  }}
                >
                  {msg('Taslağı at')}
                </button>
                <button
                  className="primary"
                  disabled={busy || !draft.text.trim()}
                  onClick={() => commit(false)}
                >
                  {saved
                    ? msg('Kayıtlı notu değiştir')
                    : msg('Toplantıya kaydet')}
                </button>
              </div>
            </>
          ) : (
            <>
              <NotePreview text={note.text} />
              {confirm ? (
                <>
                  <p>
                    {msg(
                      'Kaydedilen not silinsin mi? Transkript ve ses kaydı korunur.',
                    )}
                  </p>
                  <div className="row">
                    <button onClick={() => ask(false)}>{msg('Vazgeç')}</button>
                    <button
                      disabled={busy}
                      className="red"
                      onClick={() =>
                        run(async () => {
                          await save();
                          ask(false);
                          showForm(true);
                        })
                      }
                    >
                      {msg('Notu sil')}
                    </button>
                  </div>
                </>
              ) : (
                <div className="row">
                  <button onClick={() => ask(true)}>{msg('Notu sil')}</button>
                  <button className="primary" onClick={() => showForm(true)}>
                    {msg('Yeni özet hazırla')}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      ) : (
        data && (
          <>
            {provider ? (
              <>
                <label>
                  {msg('Sağlayıcı ve model')}
                  <select
                    disabled={busy}
                    value={provider.id}
                    onChange={(e) => choose(e.target.value)}
                  >
                    {data.providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.model}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  {msg('Bu toplantı için talimat')}
                  <textarea
                    disabled={busy}
                    rows={5}
                    value={prompt}
                    onChange={(e) => change(e.target.value)}
                  />
                </label>
                <div className="noteInfo">
                  <strong>{provider.base}</strong>
                  <p>
                    {msg(
                      'Özet oluşturduğunda talimatlar, konuşmacı adları ve zaman damgalı transkript bu adrese gönderilir. Ses dosyası paylaşılmaz.',
                    )}
                  </p>
                </div>
                {busy ? (
                  <>
                    <p role="status">
                      {tr('Özet hazırlanıyor…', 'Preparing summary…')}
                    </p>
                    {partial && <NotePreview text={partial} />}
                    <button onClick={() => running.current?.abort()}>
                      {tr('Durdur', 'Stop')}
                    </button>
                  </>
                ) : (
                  <div className="row">
                    <button onClick={() => change(data.defaultUser)}>
                      {msg('Varsayılana dön')}
                    </button>
                    <button
                      className="primary"
                      disabled={!prompt.trim()}
                      onClick={() =>
                        run(async () => {
                          const ctrl = new AbortController();
                          running.current = ctrl;
                          stream('');
                          const text = await llm<string>(
                            {
                              kind: 'summary',
                              base: provider.base,
                              model: provider.model,
                              meetingId: meeting.id,
                              language: outputLanguage(
                                'notes',
                                meeting.data.language,
                              ),
                              providerId: provider.id,
                              prompt,
                            },
                            ctrl.signal,
                            stream,
                            () =>
                              stream(
                                tr(
                                  'Uzun kayıt bölümler halinde özetleniyor…',
                                  'Summarizing a long recording in sections…',
                                ),
                              ),
                          );
                          setDraft({
                            text,
                            provider: provider.name,
                            model: provider.model,
                            createdAt: new Date().toISOString(),
                          });
                        })
                      }
                    >
                      <NotebookText />
                      {msg('Özet oluştur')}
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p>
                {msg('Özet oluşturmak için önce bir LLM sağlayıcısı ekle.')}
              </p>
            )}
            {!busy && (
              <div className="row">
                {saved && (
                  <button onClick={() => showForm(false)}>
                    {msg('Kayıtlı nota dön')}
                  </button>
                )}
                <button onClick={configure}>
                  {provider ? msg('Sağlayıcı ayarları') : msg('Sağlayıcı ekle')}
                </button>
              </div>
            )}
          </>
        )
      )}
      {error}
    </>
  );
}
