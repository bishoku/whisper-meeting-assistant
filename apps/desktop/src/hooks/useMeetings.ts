import { useState, useEffect, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen, once } from '@tauri-apps/api/event';
import {
  AudioSource,
  Meeting,
  DiarizedResultPayload,
  PartialResultPayload,
  RecordingTranscript,
  CapturableApp,
} from '../types';
import * as store from '../services/meetingStorage';

const core = <T = void>(name: string, args?: Record<string, unknown>) =>
  invoke<T>('plugin:whisper-core|' + name, args);
export function useMeetings() {
  const [items, setItems] = useState<Meeting[]>([]);
  const [selected, select] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [live, setLive] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [partial, setPartial] = useState('');
  const [progress, setProgress] = useState(0);
  const draft = useRef<Meeting | null>(null);
  const aliases = useRef<Record<string, string>>({});
  const listeners = useRef<(() => void)[]>([]);
  const queued = useRef(Promise.resolve());
  const current = items.find((m) => m.id === selected);
  const locked = !!busy || live || unsaved;
  const put = (m: Meeting) =>
    setItems((old) =>
      old.some((x) => x.id === m.id)
        ? old.map((x) => (x.id === m.id ? m : x))
        : [m, ...old],
    );
  const refresh = async () => setItems(await store.list());
  useEffect(() => {
    localStorage.removeItem('whisper_saved_meetings');
    refresh().catch((e) => setError(String(e)));
  }, []);
  async function task(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setNotice('');
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy('');
    }
  }
  function patch(data: Partial<Meeting['data']>) {
    const m = draft.current!;
    draft.current = { ...m, data: { ...m.data, ...data } };
    put(draft.current);
  }
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => {
      if (!draft.current) return;
      patch({
        durationMs: Date.now() - Date.parse(draft.current.data.createdAt),
      });
    }, 1000);
    const autosave = setInterval(() => {
      const m = draft.current;
      if (m)
        queued.current = queued.current
          .then(async () => {
            await store.save(m);
          })
          .catch((e) => setError('Geçici kayıt yazılamadı. ' + e));
    }, 5000);
    return () => {
      clearInterval(timer);
      clearInterval(autosave);
    };
  }, [live]);
  async function connect() {
    const partials = { Mic: '', System: '' };
    const show = () =>
      setPartial(Object.values(partials).filter(Boolean).join(' · '));
    listeners.current.push(
      await listen<PartialResultPayload>(
        'whisper-core-partial-result',
        ({ payload: p }) => {
          if (p.channel) {
            partials[p.channel] = p.text;
            show();
          } else setPartial(p.text);
        },
      ),
    );
    listeners.current.push(
      await listen<DiarizedResultPayload>(
        'whisper-core-diarized-result',
        ({ payload }) => {
          if (!draft.current) return;
          const segments = [...draft.current.data.segments];
          for (const seg of payload.segments) {
            partials[seg.channel] = '';
            const speaker_id =
              aliases.current[seg.speaker_id] || seg.speaker_id;
            if (
              seg.text.trim() &&
              !segments.some(
                (x) =>
                  x.speaker_id === speaker_id &&
                  x.start_ms === seg.start_ms &&
                  x.text === seg.text,
              )
            )
              segments.push({ ...seg, speaker_id });
          }
          show();
          patch({ segments: segments.sort((a, b) => a.start_ms - b.start_ms) });
        },
      ),
    );
  }
  function disconnect() {
    listeners.current.splice(0).forEach((f) => f());
    setPartial('');
  }
  function start(
    title: string,
    source: AudioSource,
    target: CapturableApp | undefined,
    audio: boolean,
  ) {
    return task('Başlatılıyor…', async () => {
      if (source !== 'mic') {
        if (
          !target ||
          !(await core<boolean>('check_screen_capture_permission'))
        )
          throw Error('Uygulama ve kayıt iznini kontrol edin.');
        const apps = await core<CapturableApp[]>('list_capturable_apps');
        if (!apps.some((a) => a.bundle_id === target.bundle_id))
          throw Error('Seçilen uygulama kapalı. Listeyi yenileyin.');
      }
      const sourceName =
        source === 'mic'
          ? 'Mikrofon'
          : target!.name + (source === 'both' ? ' + mikrofon' : '');
      const now = new Date();
      const m = await store.create(
        {
          title:
            title.trim() ||
            sourceName +
              ' · ' +
              now.toLocaleTimeString('tr-TR', {
                hour: '2-digit',
                minute: '2-digit',
              }),
          createdAt: now.toISOString(),
          source,
          sourceName,
          durationMs: 0,
          segments: [],
          names: {},
        },
        audio,
      );
      draft.current = m;
      aliases.current = {};
      const undo: (() => Promise<unknown>)[] = [];
      try {
        await connect();
        await core('start_stream', { context: { language: 'tr' } });
        undo.push(() => core('stop_stream'));
        if (audio) {
          await core('start_recording', {
            outputPath: m.wavPath,
            dualChannel: source === 'both',
          });
          undo.unshift(() => core('stop_recording'));
        }
        if (source !== 'mic') {
          await core('start_sck_capture', {
            bundleId: target!.bundle_id,
            captureMic: false,
          });
          undo.push(() => core('stop_sck_capture'));
        }
        if (source !== 'sck') {
          await invoke('start_capture');
          undo.push(() => invoke('stop_capture'));
        }
        localStorage.setItem('lastSource', source);
        if (target) localStorage.setItem('lastBundle', target.bundle_id);
        put(draft.current);
        select(m.id);
        setLive(true);
      } catch (e) {
        for (const cleanup of undo.reverse())
          await cleanup().catch(console.error);
        disconnect();
        draft.current = null;
        await store.save(m, true);
        await store.remove(m.id);
        await refresh();
        throw Error('Başlatılamadı. ' + e);
      }
    });
  }
  async function finish() {
    await queued.current;
    setUnsaved(true);
    const m = await store.save(draft.current!, true);
    put(m);
    draft.current = null;
    setUnsaved(false);
    setNotice('Toplantı arşive kaydedildi.');
  }
  function stop() {
    return task('Tamamlanıyor…', async () => {
      const m = draft.current!;
      setLive(false);
      const durationMs = Date.now() - Date.parse(m.data.createdAt);
      const errors: string[] = [];
      const report = (e: unknown) => {
        errors.push(String(e));
      };
      if (m.data.source !== 'sck') await invoke('stop_capture').catch(report);
      if (m.data.source !== 'mic') await core('stop_sck_capture').catch(report);
      let signal!: () => void;
      const drained = new Promise<void>((resolve) => (signal = resolve));
      const off = await once('whisper-core-stream-stopped', () =>
        signal(),
      ).catch(report);
      await core('stop_stream').catch(report);
      if (off) {
        await Promise.race([drained, new Promise((r) => setTimeout(r, 2000))]);
        off();
      }
      if (m.wavPath) await core('stop_recording').catch(report);
      disconnect();
      patch({ durationMs, issue: errors.join(' ') || undefined });
      await finish();
    });
  }
  function edit(data: Partial<Meeting['data']>) {
    if (live) {
      patch(data);
      return;
    }
    if (current)
      return task('Kaydediliyor…', async () =>
        put(
          await store.save({ ...current, data: { ...current.data, ...data } }),
        ),
      );
  }
  function rename(id: string, name: string, merge: string) {
    const m = draft.current || current!;
    if (!merge) return edit({ names: { ...m.data.names, [id]: name.trim() } });
    for (const key in aliases.current)
      if (aliases.current[key] === id) aliases.current[key] = merge;
    aliases.current[id] = merge;
    return edit({
      segments: m.data.segments.map((s) =>
        s.speaker_id === id ? { ...s, speaker_id: merge } : s,
      ),
    });
  }
  function transcribe(m: Meeting) {
    return task('Yazıya dökülüyor', async () => {
      setProgress(0);
      const off = await listen<{ percent: number }>(
        'whisper-core-recording-transcribe-progress',
        (e) => setProgress(Math.round(e.payload.percent)),
      );
      try {
        const result = await core<RecordingTranscript>('transcribe_recording', {
          recordingPath: m.wavPath,
          language: 'tr',
        });
        if (!result.segments.length)
          throw Error('Konuşma bulunamadı. Mevcut içerik korundu.');
        const segments =
          m.data.source === 'mic'
            ? result.segments.map((s) => ({ ...s, speaker_id: 'Sen' }))
            : result.segments;
        put(
          await store.save(
            {
              ...m,
              data: {
                ...m.data,
                segments,
                names: {},
                notes: m.data.notes && { ...m.data.notes, outdated: true },
                durationMs: result.duration_ms,
                issue: undefined,
              },
            },
            true,
          ),
        );
        setNotice('Metin güncellendi.');
      } finally {
        off();
      }
    });
  }
  function remove(rows: Meeting[], audioOnly: boolean) {
    return task('Siliniyor…', async () => {
      let missing = 0,
        done = 0;
      const failures: string[] = [];
      for (const row of rows) {
        try {
          if (await store.remove(row.id, audioOnly)) missing++;
          done++;
          if (!audioOnly && row.id === selected) select('');
        } catch (e) {
          failures.push(row.data.title + ' · ' + e);
        }
      }
      await refresh();
      setNotice(
        (audioOnly ? done + ' ses kaydı' : done + ' toplantı') +
          ' silindi.' +
          (missing ? ' ' + missing + ' ses dosyası zaten yoktu.' : ''),
      );
      if (failures.length)
        setError(
          failures.length +
            ' işlem başarısız. Tekrar deneyin. ' +
            failures.join(' / '),
        );
    });
  }
  return {
    favorite: (m: Meeting) =>
      task('Kaydediliyor…', async () =>
        put(
          await store.save({
            ...m,
            data: { ...m.data, favorite: !m.data.favorite },
          }),
        ),
      ),
    items,
    current,
    select,
    live,
    busy,
    locked,
    notice,
    setNotice,
    error,
    setError,
    partial,
    progress,
    unsaved,
    start,
    stop,
    edit,
    async saveNotes(notes: Meeting['data']['notes']) {
      if (!current || locked) throw Error('Toplantı kayda hazır değil.');
      put(await store.save({ ...current, data: { ...current.data, notes } }));
    },
    rename,
    transcribe,
    remove,
    retry: () => task('Kaydediliyor…', finish),
  };
}
