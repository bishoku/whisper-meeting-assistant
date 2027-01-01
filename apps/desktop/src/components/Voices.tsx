import { useState, useEffect, useRef } from 'react';
import { AudioLines, Trash2, Pencil } from 'lucide-react';
import { msg } from '../i18n';
import {
  enabled,
  eligible,
  listProfiles,
  message,
  voice,
  ready,
  type Profile,
  type Identity,
  profileTarget,
} from '../services/voices';
import { speaker, speakers } from '../services/meetingStorage';
import type { Meeting } from '../types';
import './voices.css';

export function VoiceSettings({ diarization }: { diarization: boolean }) {
  const [on, toggle] = useState(enabled);
  const [rows, set] = useState<Profile[]>([]);
  const [error, fail] = useState('');
  const [busy, work] = useState(false);
  const [edit, select] = useState('');
  const [name, type] = useState('');
  const [confirm, ask] = useState('');
  async function run(fn: () => Promise<unknown>) {
    work(true);
    fail('');
    try {
      await fn();
      set(await listProfiles());
      select('');
      ask('');
    } catch (e) {
      fail(message(e));
    } finally {
      work(false);
    }
  }
  useEffect(() => {
    void run(async () => {});
  }, []);
  return (
    <div className="voiceSettings">
      <p>
        {msg(
          'Yalnızca izin veren kişilerin seslerini kullan. Etkinleştirildiğinde uygulama sesinden kısa örnekler geçici olarak bellekte tutulur. Öneriler adları kendiliğinden değiştirmez.',
        )}
      </p>
      <button
        className="toggle"
        role="switch"
        aria-checked={on}
        onClick={() => {
          localStorage.setItem('voice.recognition', on ? 'off' : 'on');
          toggle(!on);
        }}
      >
        <span>
          {msg('Konuşmacıları tanı')}
          <small>WeSpeaker · {msg('Bu Mac’te çalışır')}</small>
        </span>
        <i />
      </button>
      {on && !diarization && (
        <small className="message warning">
          {msg('Canlı tanıma için konuşmacı ayrımını aç.')}
        </small>
      )}
      <b>
        {msg('Ses profilleri')} · {rows.length}
      </b>
      <p>
        {msg(
          'Profil eklemek için toplantıda bir konuşmacının adına tıkla. Profiller şifrelenir ve toplantı silinse de burada kalır. Profil silmek eski transkriptleri değiştirmez.',
        )}
      </p>
      {rows.map((p) => (
        <div className="profileItem" key={p.id}>
          {edit === p.id ? (
            <>
              <input
                aria-label={msg('Ad')}
                maxLength={140}
                value={name}
                onChange={(e) => type(e.target.value)}
              />
              <button onClick={() => select('')}>{msg('Vazgeç')}</button>
              <button
                disabled={busy || !name.trim()}
                onClick={() =>
                  run(() => voice({ op: 'rename', profile: p.id, name }))
                }
              >
                {msg('Kaydet')}
              </button>
            </>
          ) : (
            <>
              <AudioLines size={18} />
              <span>
                {p.name}
                <small>
                  {msg('Örnek sayısı')} · {p.count}
                </small>
              </span>
              <button
                disabled={busy}
                aria-label={p.name + ' · ' + msg('Adı değiştir')}
                onClick={() => {
                  select(p.id);
                  type(p.name);
                  ask('');
                }}
              >
                <Pencil />
              </button>
              <button
                disabled={busy}
                aria-label={p.name + ' · ' + msg('Sil')}
                onClick={() => {
                  ask(p.id);
                  select('');
                }}
              >
                <Trash2 />
              </button>
            </>
          )}
        </div>
      ))}
      {error && <small role="alert">{error}</small>}
      {confirm ? (
        <>
          <p>
            {confirm === 'all'
              ? msg('Tüm ses profilleri kalıcı olarak silinsin mi?')
              : rows.find((p) => p.id === confirm)?.name +
                ' · ' +
                msg('Ses profili silinsin mi?')}
          </p>
          <div className="row">
            <button onClick={() => ask('')}>{msg('Vazgeç')}</button>
            <button
              disabled={busy}
              className="red"
              onClick={() =>
                run(() =>
                  voice(
                    confirm === 'all'
                      ? { op: 'clear' }
                      : { op: 'delete', profile: confirm },
                  ),
                )
              }
            >
              {msg('Kalıcı olarak sil')}
            </button>
          </div>
        </>
      ) : (
        (rows.length > 0 || error) && (
          <button className="red" disabled={busy} onClick={() => ask('all')}>
            {msg('Tüm ses profillerini sil')}
          </button>
        )
      )}
    </div>
  );
}

type Props = {
  m: Meeting;
  live: boolean;
  busy: boolean;
  rename: (id: string, name: string, merge: string, profile?: string) => void;
  edit: (id: string) => void;
};
export function Suggestions({ m, live, busy, rename, edit }: Props) {
  const [matches, set] = useState<Record<string, Identity>>({});
  const [status, notify] = useState('');
  const [scanning, scan] = useState(false);
  const attempted = useRef(new Map<string, number>());
  const dismissed = useRef(new Set<string>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function check(speaker: string) {
    return voice<Identity | null>({ op: 'match', speaker, id: m.id, live });
  }
  useEffect(() => {
    if (!live || busy) return;
    for (const { key, batch } of ready(m)) {
      if (
        (attempted.current.get(key) || 0) >= batch ||
        dismissed.current.has(key) ||
        matches[key]
      )
        continue;
      attempted.current.set(key, batch);
      void check(key)
        .then((candidate) => {
          if (candidate && mounted.current && !dismissed.current.has(key))
            set((prev) => ({ ...prev, [key]: candidate }));
        })
        .catch((e) => {
          if (
            mounted.current &&
            !['voice.short', 'voice.mixed'].includes(String(e))
          )
            notify(message(e));
        });
    }
  }, [m.data.segments, m.data.names, live, busy]);
  function useful(key: string, hit: Identity) {
    // A rescan can repair duplicate labels saved before profile links existed.
    return hit.name !== m.data.names[key] || !!profileTarget(m, key, hit);
  }
  async function rescan() {
    scan(true);
    notify('');
    set({});
    dismissed.current.clear();
    try {
      if (!(await listProfiles()).length) {
        notify(msg('Önce bir ses profili oluştur.'));
        return;
      }
      const result: Record<string, Identity> = {};
      for (const key of speakers(m).filter(eligible)) {
        if (!mounted.current) return;
        try {
          const hit = await check(key);
          if (hit && useful(key, hit)) result[key] = hit;
        } catch (e) {
          if (!['voice.short', 'voice.mixed'].includes(String(e))) throw e;
        }
      }
      set(result);
      if (!Object.keys(result).length)
        notify(msg('Yeni bir eşleşme bulunamadı.'));
    } catch (e) {
      notify(message(e));
    } finally {
      scan(false);
    }
  }
  const item = Object.entries(matches).find(
    ([key, hit]) =>
      !dismissed.current.has(key) &&
      (!live || !m.data.names[key]) &&
      useful(key, hit) &&
      m.data.segments.some((s) => s.speaker_id === key),
  );
  function dismiss(key: string) {
    dismissed.current.add(key);
    set((old) => {
      const next = { ...old };
      delete next[key];
      return next;
    });
  }
  const target = item ? profileTarget(m, item[0], item[1]) : '';
  if (!item && !status && live) return null;
  return (
    <div className="voiceSuggestion">
      {item ? (
        <>
          <span>
            {speaker(m, item[0])} · {msg('Olası eşleşme')}{' '}
            <strong>{item[1].name}</strong>
          </span>
          <button
            className="primary"
            disabled={busy}
            onClick={() => {
              if (target === null) return edit(item[0]);
              rename(item[0], item[1].name, target, item[1].id);
              dismiss(item[0]);
            }}
          >
            {target === null ? msg('Konuşmacıyı düzenle') : target ? msg('Birleştir') : msg('Onayla')}
          </button>
          <button disabled={busy} onClick={() => edit(item[0])}>
            {msg('Başka kişi')}
          </button>
          <button disabled={busy} onClick={() => dismiss(item[0])}>
            {msg('Reddet')}
          </button>
        </>
      ) : (
        <>
          {!live && (
            <button disabled={busy || scanning} onClick={rescan}>
              <AudioLines size={16} />
              {scanning ? msg('Karşılaştırılıyor…') : msg('Kişileri tanı')}
            </button>
          )}
          {status && <small role="status">{status}</small>}
        </>
      )}
    </div>
  );
}

export function Enrollment({
  m,
  live,
  id,
  value,
  save,
}: {
  m: Meeting;
  live: boolean;
  id: string;
  value: string;
  save: (hit: Identity) => void;
}) {
  const [rows, set] = useState<Profile[]>([]);
  const [profile, choose] = useState('');
  const [consent, allow] = useState(false);
  const [busy, work] = useState(false);
  const [error, fail] = useState('');
  useEffect(() => {
    listProfiles()
      .then(set)
      .catch((e) => fail(message(e)));
  }, []);
  const name = rows.find((p) => p.id === profile)?.name || value.trim();
  const target = name ? profileTarget(m, id, { id: profile, name }) : '';
  async function enroll() {
    work(true);
    fail('');
    try {
      const hit = await voice<Identity>({
        op: 'enroll',
        id: m.id,
        speaker: id,
        live,
        profile: profile || null,
        name,
      });
      save(hit);
    } catch (e) {
      fail(message(e));
    } finally {
      work(false);
    }
  }
  return (
    <details className="enroll">
      <summary>{msg('Gelecek toplantılarda tanı')}</summary>
      <p>
        {msg(
          'Bu kişinin izniyle yalnızca ses özellikleri ve adı şifreli saklanır. Profil, toplantıdan bağımsızdır. Aynı toplantıdan yeniden ekleme önceki örneği değiştirir.',
        )}
      </p>
      <select
        aria-label={msg('Ses profilleri')}
        disabled={busy}
        value={profile}
        onChange={(e) => {
          choose(e.target.value);
          allow(false);
          fail('');
        }}
      >
        <option value="">
          {msg('Yeni profil')} · {value.trim() || msg('Ad gir')}
        </option>
        {rows.map((p) => (
          <option key={p.id} value={p.id}>
            {msg('Örnek ekle')} · {p.name}
          </option>
        ))}
      </select>
      <label>
        <input
          type="checkbox"
          disabled={busy}
          checked={consent}
          onChange={(e) => allow(e.target.checked)}
        />
        {msg('Bu kişinin izni var.')}
      </label>
      <button
        type="button"
        className="primary"
        disabled={!consent || !name || busy || target === null}
        onClick={enroll}
      >
        {busy ? msg('İşleniyor…') : msg('Profili kaydet ve adı uygula')}
        {target && ' · ' + msg('Birleştir') + ' · ' + speaker(m, target)}
      </button>
      {target === null && <small>{msg('Konuşmacıyı düzenle')} · {msg('Birleştir')}</small>}
      {error && <small role="alert">{error}</small>}
    </details>
  );
}
