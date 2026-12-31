import { useState, useEffect } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Pencil, Plus, Trash2, NotebookText } from 'lucide-react';
import type { Meeting } from '../types';

type Provider = {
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
      fail(String(e));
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

export function NoteSettings({ back }: { back?: () => void }) {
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
  if (!data) return error || <p>Yükleniyor…</p>;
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
    };
    const ready = !!base.trim() && (!cloud || editing.hasKey || !!key.trim());
    const selected = manual || models.includes(model) ? model : '';
    const check = (list: boolean) =>
      run(async () => {
        notify('');
        setPending(list ? 'Modeller alınıyor…' : 'Model yanıtı bekleniyor…');
        try {
          if (list) {
            const ids = await invoke<string[]>('list_note_models', { input });
            setModels(ids);
            setManual(false);
          } else {
            await invoke('test_note_provider', { input });
            notify('Bağlantı başarılı. ' + model + ' yanıt verdi.');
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
            notify('Sağlayıcı kaydedildi.');
          });
        }}
      >
        <fieldset disabled={busy} className="providerForm">
          <strong>
            {editing.id ? 'Sağlayıcıyı düzenle' : 'Sağlayıcı ekle'}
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
                OpenAI uyumlu
              </button>
            </div>
          )}
          <div className="row">
            <label>
              Sağlayıcı adı
              <input
                required
                value={name}
                onChange={(e) => edit({ ...editing, name: e.target.value })}
              />
            </label>
            <label>
              API adresi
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
              ? 'Adres değişikliği için yeni sağlayıcı ekle.'
              : cloud
                ? 'OpenAI API erişimi ve kullanım kredisi gerekir.'
                : 'Chat Completions uyumlu bir HTTPS adresi gir. HTTP yalnızca bu Mac’teki sunucular için kullanılabilir.'}
          </p>
          <label>
            API anahtarı{!cloud && ' (isteğe bağlı)'}
            <input
              type="password"
              autoComplete="new-password"
              required={cloud && !editing.hasKey}
              disabled={clear}
              placeholder={
                editing.hasKey ? 'Boş bırakırsan mevcut anahtar korunur' : ''
              }
              value={key}
              onChange={(e) => {
                resetConnection();
                setKey(e.target.value);
              }}
            />
          </label>
          <p>Anahtar yalnızca macOS Anahtar Zinciri’nde saklanır.</p>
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
                ? 'Anahtarı kaldırmaktan vazgeç'
                : 'Kaydederken anahtarı kaldır'}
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
                {manual ? 'Listeden seç' : 'Elle gir'}
              </button>
            )}
            <button
              type="button"
              disabled={!ready || busy}
              onClick={() => check(true)}
            >
              {models.length ? 'Listeyi yenile' : 'Modelleri getir'}
            </button>
          </div>
          {manual ? (
            <input
              aria-label="Model adı"
              required
              value={model}
              placeholder="Model adını elle gir"
              onChange={(e) => updateModel(e.target.value)}
            />
          ) : (
            <select
              aria-label="Model seç"
              required
              value={selected}
              onChange={(e) => updateModel(e.target.value)}
            >
              <option value="" disabled>
                {models.length} model · Bir model seç
              </option>
              {models.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          )}
          <p>
            Test, seçtiğin modele kısa bir mesaj gönderir. Toplantı verisi
            paylaşılmaz. Sağlayıcı ücret alabilir.
          </p>
          {error ||
            ((pending || status) && (
              <p className="noteInfo" role="status">
                {pending || status}
              </p>
            ))}
          <div className="row">
            <button disabled={busy} type="button" onClick={() => select()}>
              Vazgeç
            </button>
            <button
              type="button"
              disabled={busy || !ready || !selected.trim()}
              onClick={() => check(false)}
            >
              Bağlantıyı test et
            </button>
            <button className="primary" disabled={busy || !selected.trim()}>
              Sağlayıcıyı kaydet
            </button>
          </div>
        </fieldset>
      </form>
    );
  }
  return (
    <>
      <div className="providerRow">
        <strong>LLM sağlayıcıları</strong>
        <button disabled={busy} onClick={() => select(preset)}>
          <Plus />
          Sağlayıcı ekle
        </button>
      </div>
      {!data.providers.length && (
        <p>
          OpenAI veya kendi sunucunu ekleyerek tamamlanan toplantılardan not
          oluşturabilirsin.
        </p>
      )}
      {data.providers.map((p) => (
        <div className="providerRow" key={p.id}>
          {removing === p.id ? (
            <>
              <span>
                {p.name} ve varsa anahtarı silinsin mi? Kayıtlı notların
                korunur.
              </span>
              <button disabled={busy} onClick={() => remove('')}>
                Vazgeç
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
                Sil
              </button>
            </>
          ) : (
            <>
              <span>
                <strong>{p.name}</strong> · {p.model}
                <small>
                  {p.base} · {p.hasKey ? 'Anahtar kayıtlı' : 'Anahtarsız'}
                </small>
              </span>
              <button
                aria-label={p.name + ' düzenle'}
                disabled={busy}
                onClick={() => select(p)}
              >
                <Pencil />
              </button>
              <button
                aria-label={p.name + ' sil'}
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
      <label>
        Sistem talimatı · Tüm sağlayıcılar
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
          Varsayılana dön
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
              notify('Sistem talimatı kaydedildi.');
            })
          }
        >
          Talimatı kaydet
        </button>
      </div>
      {error || (status && <p role="status">{status}</p>)}
      {back && <button onClick={back}>Toplantı notlarına dön</button>}
    </>
  );
}

export function MeetingNotes({
  meeting,
  save,
  configure,
}: {
  meeting: Meeting;
  save: (note?: Note) => Promise<void>;
  configure: () => void;
}) {
  const { data, run, error, busy } = useSettings();
  const saved = meeting.data.notes;
  const [compose, showForm] = useState(!saved);
  const [draft, setDraft] = useState<Note>();
  const [confirm, ask] = useState(false);
  const [id, choose] = useState('');
  const [input, change] = useState<string>();
  const provider =
    data?.providers.find((p) => p.id === id) ?? data?.providers[0];
  const prompt = input ?? data?.defaultUser ?? '';
  const note = draft ?? (!compose ? saved : undefined);
  return (
    <>
      <h2>
        {draft
          ? 'Not önizlemesi'
          : compose
            ? 'Toplantıyı özetle'
            : 'Toplantı notları'}
      </h2>
      <p>{meeting.data.title}</p>
      {note ? (
        <>
          <p>
            {note.provider} · {note.model} ·{' '}
            {new Date(note.createdAt).toLocaleString('tr-TR')}
          </p>
          {note.outdated && <p>Bu nottan sonra transkript yenilendi.</p>}
          {draft ? (
            <>
              <textarea
                aria-label="Not taslağı"
                rows={12}
                value={draft.text}
                onChange={(e) => setDraft({ ...draft, text: e.target.value })}
              />
              <p>
                Kaydetmeden kapatırsan taslak silinir. Kaydetmeden önce
                kararları ve isimleri kontrol et.
              </p>
              <div className="row">
                <button
                  disabled={busy}
                  onClick={() => {
                    setDraft(undefined);
                    showForm(!saved);
                  }}
                >
                  Taslağı at
                </button>
                <button
                  className="primary"
                  disabled={busy || !draft.text.trim()}
                  onClick={() =>
                    run(async () => {
                      await save({ ...draft, text: draft.text.trim() });
                      setDraft(undefined);
                      showForm(false);
                    })
                  }
                >
                  {saved ? 'Kayıtlı notu değiştir' : 'Toplantıya kaydet'}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="noteBody" tabIndex={0}>
                {note.text}
              </div>
              {confirm ? (
                <>
                  <p>
                    Kaydedilen not silinsin mi? Transkript ve ses kaydı korunur.
                  </p>
                  <div className="row">
                    <button onClick={() => ask(false)}>Vazgeç</button>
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
                      Notu sil
                    </button>
                  </div>
                </>
              ) : (
                <div className="row">
                  <button onClick={() => ask(true)}>Notu sil</button>
                  <button className="primary" onClick={() => showForm(true)}>
                    Yeni özet hazırla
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
                  Sağlayıcı ve model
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
                  Bu toplantı için talimat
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
                    Özet oluşturduğunda talimatlar, konuşmacı adları ve zaman
                    damgalı transkript bu adrese gönderilir. Ses dosyası
                    paylaşılmaz.
                  </p>
                </div>
                {busy ? (
                  <p role="status">
                    Özet hazırlanıyor… Kapatırsan yanıtı göremezsin.
                  </p>
                ) : (
                  <div className="row">
                    <button onClick={() => change(data.defaultUser)}>
                      Varsayılana dön
                    </button>
                    <button
                      className="primary"
                      disabled={!prompt.trim()}
                      onClick={() =>
                        run(async () => {
                          const text = await invoke<string>('generate_notes', {
                            meetingId: meeting.id,
                            providerId: provider.id,
                            prompt,
                          });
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
                      Özet oluştur
                    </button>
                  </div>
                )}
              </>
            ) : (
              <p>Özet oluşturmak için önce bir LLM sağlayıcısı ekle.</p>
            )}
            {!busy && (
              <div className="row">
                {saved && (
                  <button onClick={() => showForm(false)}>
                    Kayıtlı nota dön
                  </button>
                )}
                <button onClick={configure}>
                  {provider ? 'Sağlayıcı ayarları' : 'Sağlayıcı ekle'}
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
