import { useEffect, useState, useRef } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { ArrowLeft, FileAudio, FileUp, ShieldCheck } from 'lucide-react';
import type { useMeetings } from '../hooks/useMeetings';
import { tr } from '../services/memory';
import { msg, type Language } from '../i18n';
import { SpeechLanguage } from './OutputLanguage';
import { formatMsToShortTime as time } from '../utils/exportTranscript';
import type { Meeting } from '../types';

type Archive = ReturnType<typeof useMeetings>;
type Input = { token: string; name: string; seconds: number };
type Step = 'decode' | 'speech' | 'speakers' | 'save';
const failure = (e: unknown) => {
  switch (String(e)) {
    case 'unsupported':
      return tr(
        'Dosya açılamadı. Mono veya stereo WAV, M4A ya da MP3 seç.',
        'Cannot open this file. Choose a mono or stereo WAV, M4A or MP3.',
      );
    case 'silent':
      return tr(
        'Konuşma bulunamadı. Toplantı oluşturulmadı. Dili ve kaydı kontrol et.',
        'No speech detected. No meeting was created. Check the language and recording.',
      );
    case 'memory':
      return tr(
        'Bu kayıt için yeterli bellek yok.',
        'Not enough memory for this recording.',
      );
    default:
      return (
        tr(
          'İçe aktarılamadı. Dosyayı ve boş disk alanını kontrol et.',
          'Import failed. Check the file and available disk space.',
        ) +
        ' ' +
        String(e)
      );
  }
};
export function useAudioFile(h: Archive) {
  const [file, set] = useState<Input>();
  const busy = useRef(false);
  const blocked = useRef(false);
  blocked.current = h.locked;
  async function choose(drop = false) {
    if (busy.current || blocked.current) return;
    busy.current = true;
    try {
      await h.task(
        tr('Dosya kontrol ediliyor…', 'Checking file…'),
        async () => {
          try {
            const input = await invoke<Input | null>('choose_audio', { drop });
            if (input) set(input);
          } catch (e) {
            h.setError(failure(e));
          }
        },
      );
    } finally {
      busy.current = false;
    }
  }
  useEffect(() => {
    const off = listen<number>('import-drop', ({ payload }) => {
      if (blocked.current || document.querySelector('dialog[open]')) return;
      if (payload !== 1) {
        h.setError(
          tr('Tek bir ses dosyası bırak.', 'Drop one audio file at a time.'),
        );
        return;
      }
      void choose(true);
    });
    return () => {
      void off.then((f) => f());
    };
  }, []);
  return {
    file,
    choose,
    back: () => {
      set(undefined);
      h.setError('');
      h.setNotice('');
    },
  };
}
export function localMinute(date: Date) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export function titleFromFile(name: string) {
  return (
    name
      .replace(/\.(wav|mp3|m4a)$/i, '')
      .trim()
      .slice(0, 140) || name.slice(0, 140)
  );
}
export function AudioImport({
  h,
  file,
  back,
  choose,
  language,
  keep,
  ready,
}: {
  h: Archive;
  file: Input;
  back: () => void;
  choose: () => void;
  language: Language;
  keep: boolean;
  ready: boolean;
}) {
  const [title, set] = useState(() => titleFromFile(file.name));
  const [when, date] = useState(() => localMinute(new Date()));
  const [audio, store] = useState(keep);
  const [speech, change] = useState(language);
  const [progress, show] = useState<[Step, number]>();
  const [stopping, stop] = useState(false);
  const labels = {
    decode: tr('Ses dönüştürülüyor', 'Converting audio'),
    speech: msg('Yazıya dökülüyor'),
    speakers: tr('Konuşmacılar ayrılıyor', 'Identifying speakers'),
    save: msg('Kaydediliyor…'),
  };
  const [stage, pct] = progress ?? ['decode', 0];
  const valid =
    title.trim() && Number.isFinite(Date.parse(when)) && ready && !h.locked;
  async function submit() {
    if (!valid) return;
    await h.task(tr('Ses içe aktarılıyor…', 'Importing audio…'), async () => {
      const off = await listen<[Step, number]>(
        'import-progress',
        ({ payload }) => show(payload),
      );
      try {
        await h.ensureLanguage(speech);
        const m = await invoke<Meeting>('import_audio', {
          options: {
            token: file.token,
            title: title.trim(),
            createdAt: new Date(when).toISOString(),
            language: speech,
            audio,
          },
        });
        h.imported(m);
      } catch (e) {
        if (e === 'cancelled')
          h.setNotice(tr('İçe aktarma iptal edildi.', 'Import cancelled.'));
        else h.setError(failure(e));
      } finally {
        off();
        show(undefined);
        stop(false);
      }
    });
  }
  return (
    <form
      className="setup importForm"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <div className="setupBody">
        <div className="hero">
          <div>
            <button type="button" disabled={h.locked} onClick={back}>
              <ArrowLeft size={15} />
              {msg('Yeni toplantı')}
            </button>
            <h1>{tr('Ses dosyasından toplantı', 'Import a recording')}</h1>
          </div>
        </div>
        <fieldset disabled={h.locked}>
          <div className="importFile">
            <FileAudio />
            <span>
              <b>{file.name}</b>
              <small>
                {time(Math.round(file.seconds * 1000))} ·{' '}
                {file.name.split('.').pop()?.toUpperCase()}
              </small>
            </span>
            <button type="button" onClick={choose}>
              {tr('Değiştir', 'Replace')}
            </button>
          </div>
          <label>
            {msg('Toplantı adı')}
            <input
              value={title}
              required
              maxLength={140}
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <div className="meetingFields">
            <label>
              {tr('Toplantı tarihi ve saati', 'Meeting date and time')}
              <input
                type="datetime-local"
                value={when}
                required
                onChange={(e) => date(e.target.value)}
              />
            </label>
            <SpeechLanguage value={speech} change={change} />
          </div>
          <button
            className="toggle"
            type="button"
            role="switch"
            aria-checked={audio}
            onClick={() => store(!audio)}
          >
            <span>
              {tr('Sesin bir kopyasını sakla', 'Keep an audio copy')}
              <small>
                {audio
                  ? tr(
                      'Dinleme ve yeniden transkripsiyon için',
                      'For playback and retranscription',
                    ) +
                    ' · ≈ ' +
                    Math.ceil((file.seconds * 32000) / 1048576) +
                    ' MB'
                  : tr(
                      'Yalnızca metin saklanır.',
                      'Only the transcript is saved.',
                    )}
              </small>
            </span>
            <i />
          </button>
        </fieldset>
      </div>
      <div className="startArea">
        {progress ? (
          <div className="importProgress" role="status">
            <div>
              {stopping ? tr('İptal ediliyor…', 'Cancelling…') : labels[stage]}{' '}
              {stage !== 'save' && !stopping && pct + '%'}
            </div>
            {stage !== 'save' && (
              <button
                type="button"
                disabled={stopping}
                onClick={() => {
                  stop(true);
                  void invoke('cancel_audio_import').catch((e) => {
                    stop(false);
                    h.setError(String(e));
                  });
                }}
              >
                {tr('İptal et', 'Cancel')}
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="startHint">
              <ShieldCheck size={15} />
              {ready
                ? tr(
                    'Bu Mac’te işlenir. Orijinal dosya değişmez.',
                    'Processed on this Mac. Your original file stays unchanged.',
                  )
                : tr(
                    'Konuşma modeli hazır değil.',
                    'The speech model is not ready.',
                  )}
            </div>
            <button className="primary start" disabled={!valid}>
              <FileUp />
              {tr('Toplantı oluştur', 'Create meeting')}
            </button>
          </>
        )}
      </div>
    </form>
  );
}
