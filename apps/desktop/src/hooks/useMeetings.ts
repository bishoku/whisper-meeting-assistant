import { tr } from '../services/memory';
import {
  enabled as voicesEnabled,
  speakerEdit,
  session as voiceSession,
} from '../services/voices';
import type { Language } from '../i18n';
import { errorMessage, msg, locale } from '../i18n';
import { useAssistant } from './useAssistant';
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
export function useMeetings(
  ensureLanguage: (language: Language) => Promise<void>,
) {
  const [items, setItems] = useState<Meeting[]>([]);
  const [selected, select] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [bundle, setBundle] = useState<string>();
  const [live, setLive] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  const [partial, setPartial] = useState({ Mic: '', System: '' });
  const [recent, setRecent] = useState<Meeting['data']['segments'][number]>();
  const [progress, setProgress] = useState(0);
  const draft = useRef<Meeting | null>(null);
  const aliases = useRef<Record<string, string>>({});
  const listeners = useRef<(() => void)[]>([]);
  const queued = useRef(Promise.resolve());
  const current = items.find((m) => m.id === selected);
  const locked = !!busy || live || unsaved;
  const assistant = useAssistant(
    items,
    draft,
    (id, snapshot) =>
      setItems((old) => old.map((m) => (m.id === id ? { ...m, snapshot } : m))),
    setError,
  );
  const put = (m: Meeting) =>
    setItems((old) =>
      old.some((x) => x.id === m.id)
        ? old.map((x) => (x.id === m.id ? m : x))
        : [m, ...old],
    );
  const refresh = async () => setItems(await store.list());
  useEffect(() => {
    localStorage.removeItem('whisper_saved_meetings');
    refresh().catch((e) => setError(errorMessage(e)));
  }, []);
  async function task(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setNotice('');
    setError('');
    try {
      await fn();
    } catch (e) {
      setError(errorMessage(e));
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
          .catch((e) =>
            setError(msg('Geçici kayıt yazılamadı. ') + errorMessage(e)),
          );
    }, 5000);
    return () => {
      clearInterval(timer);
      clearInterval(autosave);
    };
  }, [live]);
  async function connect() {
    listeners.current.push(
      await listen<string>('capture-failed', ({ payload }) => {
        const warning =
          payload === 'Disk'
            ? tr(
                'Ses dosyasına yazılamadı. Disk alanını kontrol et. Transkript devam ediyor.',
                'Cannot write audio. Check free space. Transcription continues.',
              )
            : tr(
                'Mikrofon bağlantısını kontrol et.',
                'Check your microphone connection.',
              );
        setError(warning);
        const current = draft.current;
        if (current && !current.data.issue?.includes(warning))
          patch({
            issue: [current.data.issue, warning].filter(Boolean).join(' '),
          });
      }),
    );
    listeners.current.push(
      await listen('whisper-core-diarization-failed', () =>
        setError(msg('Konuşmacı ayrımı durdu. Transkripsiyon devam ediyor.')),
      ),
    );
    const partials = { Mic: '', System: '' };
    const show = () => setPartial({ ...partials });
    listeners.current.push(
      await listen<PartialResultPayload>(
        'whisper-core-partial-result',
        ({ payload: p }) => {
          if (p.channel) {
            partials[p.channel] = p.text;
            show();
          } else {
            partials.Mic = p.text;
            show();
          }
        },
      ),
    );
    listeners.current.push(
      await listen<DiarizedResultPayload>(
        'whisper-core-diarized-result',
        ({ payload }) => {
          if (!draft.current) return;
          assistant.skip(payload.segments);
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
            ) {
              const added = { ...seg, speaker_id };
              segments.push(added);
              setRecent(added);
            }
          }
          show();
          patch({ segments: segments.sort((a, b) => a.start_ms - b.start_ms) });
        },
      ),
    );
  }
  function disconnect() {
    listeners.current.splice(0).forEach((f) => f());
    setPartial({ Mic: '', System: '' });
    setRecent(undefined);
  }
  function start(
    title: string,
    source: AudioSource,
    target: CapturableApp | undefined,
    audio: boolean,
    language: Language,
  ) {
    return task(msg('Başlatılıyor…'), async () => {
      if (source !== 'mic') {
        if (
          !target ||
          !(await core<boolean>('check_screen_capture_permission'))
        )
          throw Error(msg('Uygulama ve kayıt iznini kontrol edin.'));
        const apps = await core<CapturableApp[]>('list_capturable_apps');
        if (!apps.some((a) => a.bundle_id === target.bundle_id))
          throw Error(msg('Seçilen uygulama kapalı. Listeyi yenileyin.'));
      }
      await ensureLanguage(language);
      const sourceName =
        source === 'mic'
          ? msg('Mikrofon')
          : target!.name + (source === 'both' ? msg(' + mikrofon') : '');
      const now = new Date();
      const m = await store.create(
        {
          title:
            title.trim() ||
            sourceName +
              ' · ' +
              now.toLocaleTimeString(locale(), {
                hour: '2-digit',
                minute: '2-digit',
              }),
          language,
          links: assistant.plan.enabled ? assistant.plan.links : [],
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
        if (voicesEnabled() && source !== 'mic') {
          await voiceSession(m.id);
          undo.push(() => voiceSession(null));
        }
        await connect();
        await core('start_stream', { context: { language } });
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
        setBundle(target?.bundle_id);
        put(draft.current);
        select(m.id);
        assistant.start();
        setLive(true);
      } catch (e) {
        for (const cleanup of undo.reverse())
          await cleanup().catch(console.error);
        disconnect();
        // Capture may already have started on one channel. Retain its data.
        patch({
          durationMs: Date.now() - now.getTime(),
          issue: errorMessage(e),
        });
        select(m.id);
        setUnsaved(true);
        const partial = await store.save(draft.current!, true);
        draft.current = null;
        setUnsaved(false);
        if (partial.data.segments.length || store.hasAudio(partial))
          put(partial);
        else {
          await store.remove(m.id);
          select('');
          await refresh();
        }
        throw Error(msg('Başlatılamadı. ') + errorMessage(e));
      }
    });
  }
  async function finish() {
    await queued.current;
    setUnsaved(true);
    const m = await store.save(draft.current!, true);
    put(m);
    draft.current = null;
    assistant.done(m);
    setUnsaved(false);
    setNotice(
      [
        msg('Toplantı arşive kaydedildi.'),
        m.data.segments.length
          ? tr('Metin kaydedildi.', 'Transcript saved.')
          : tr('Konuşma metni yok.', 'No transcript.'),
        m.wavPath
          ? store.hasAudio(m)
            ? tr('Ses kaydedildi.', 'Audio saved.')
            : tr('Ses dosyasını kontrol et.', 'Check the audio file.')
          : '',
      ]
        .filter(Boolean)
        .join(' '),
    );
  }
  function stop() {
    return task(msg('Tamamlanıyor…'), async () => {
      const m = draft.current!;
      assistant.stopTimer();
      setLive(false);
      const durationMs = Date.now() - Date.parse(m.data.createdAt);
      const errors: string[] = [];
      const report = (e: unknown) => {
        errors.push(errorMessage(e));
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
        const complete = await Promise.race([
          drained.then(() => true),
          new Promise<boolean>((resolve) =>
            setTimeout(() => resolve(false), 5000),
          ),
        ]);
        if (!complete)
          errors.push(
            tr(
              'Son transkript satırları doğrulanamadı.',
              'Could not verify final transcript lines.',
            ),
          );
        off();
      }
      if (voicesEnabled() && m.data.source !== 'mic')
        await voiceSession(null).catch(report);
      if (m.wavPath) await core('stop_recording').catch(report);
      disconnect();
      patch({
        durationMs,
        issue:
          [draft.current?.data.issue, ...errors].filter(Boolean).join(' ') ||
          undefined,
      });
      await finish();
    });
  }
  function edit(data: Partial<Meeting['data']>) {
    if (live) {
      patch(data);
      return;
    }
    if (current)
      return task(msg('Kaydediliyor…'), async () =>
        put(
          await store.save({ ...current, data: { ...current.data, ...data } }),
        ),
      );
  }
  function rename(id: string, name: string, merge: string, profile?: string) {
    const m = draft.current || current!;
    if (merge && live) {
      for (const key in aliases.current)
        if (aliases.current[key] === id) aliases.current[key] = merge;
      aliases.current[id] = merge;
    }
    return edit(speakerEdit(m, id, name, merge, profile));
  }
  function transcribe(
    m: Meeting,
    language: Language = m.data.language || 'tr',
  ) {
    return task(msg('Yazıya dökülüyor'), async () => {
      await ensureLanguage(language);
      setProgress(0);
      const off = await listen<{ percent: number }>(
        'whisper-core-recording-transcribe-progress',
        (e) => setProgress(Math.round(e.payload.percent)),
      );
      try {
        const result = await core<RecordingTranscript>('transcribe_recording', {
          recordingPath: m.wavPath,
          language,
        });
        if (!result.segments.length)
          throw Error(msg('Konuşma bulunamadı. Mevcut içerik korundu.'));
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
                language,
                segments,
                names: {},
                speakerProfiles: {},
                notes: m.data.notes && { ...m.data.notes, outdated: true },
                durationMs: result.duration_ms,
                issue: undefined,
              },
            },
            true,
          ),
        );
        setNotice(msg('Metin güncellendi.'));
      } finally {
        off();
      }
    });
  }
  function remove(rows: Meeting[], audioOnly: boolean) {
    return task(msg('Siliniyor…'), async () => {
      let missing = 0,
        done = 0;
      const failures: string[] = [];
      for (const row of rows) {
        try {
          if (await store.remove(row.id, audioOnly)) missing++;
          done++;
          if (!audioOnly && row.id === selected) select('');
        } catch (e) {
          failures.push(row.data.title + ' · ' + errorMessage(e));
        }
      }
      await refresh();
      if (audioOnly && rows.length === 1 && done === 1) {
        setNotice(
          missing
            ? msg('Eksik ses bağlantısı kaldırıldı.')
            : msg('Ses kaydı silindi. Toplantı korundu.'),
        );
        return;
      }
      if (done)
        setNotice(
          (audioOnly ? done + msg(' ses kaydı') : done + msg(' toplantı')) +
            msg(' silindi.') +
            (missing ? ' ' + missing + msg(' ses dosyası zaten yoktu.') : ''),
        );
      if (failures.length)
        setError(
          failures.length +
            msg(' işlem başarısız. Tekrar deneyin. ') +
            failures.join(' / '),
        );
    });
  }
  return {
    assistant,
    favorite: (m: Meeting) =>
      task(msg('Kaydediliyor…'), async () =>
        put(
          await store.save({
            ...m,
            data: { ...m.data, favorite: !m.data.favorite },
          }),
        ),
      ),
    ensureLanguage,
    imported(m: Meeting) {
      setItems((old) => store.newestFirst([m, ...old]));
      select(m.id);
      setNotice(tr('Toplantı içe aktarıldı.', 'Meeting imported.'));
    },
    items,
    bundle,
    refresh,
    task,
    recover: (row: Meeting) =>
      task(msg('Kaydediliyor…'), async () => {
        put(await store.save(row, true));
        setNotice(tr('Son kayıt kurtarıldı.', 'Last checkpoint recovered.'));
      }),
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
    recent,
    micId: aliases.current.Sen || 'Sen',
    progress,
    unsaved,
    start,
    stop,
    edit,
    async saveNotes(notes: Meeting['data']['notes']) {
      if (!current || locked) throw Error(msg('Toplantı kayda hazır değil.'));
      put(await store.save({ ...current, data: { ...current.data, notes } }));
    },
    rename,
    transcribe,
    remove,
    retry: () => task(msg('Kaydediliyor…'), finish),
  };
}
