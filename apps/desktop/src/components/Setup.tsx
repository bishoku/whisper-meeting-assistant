import {
  Mic,
  Monitor,
  MonitorSpeaker,
  RefreshCw,
  AudioLines,
  HardDrive,
  ShieldCheck,
} from 'lucide-react';
import { useTauriWhisper } from '../hooks/useTauriWhisper';
import { useMeetings } from '../hooks/useMeetings';
import { useState } from 'react';
type Config = ReturnType<typeof useTauriWhisper>;
export function Setup({
  c,
  h,
  settings,
}: {
  c: Config;
  h: ReturnType<typeof useMeetings>;
  settings: () => void;
}) {
  const [title, set] = useState('');
  const [audio, keep] = useState(false);
  const target = c.capturableApps.find(
    (a) => a.bundle_id === c.selectedAppBundleId,
  );
  const needsApp = c.audioSource !== 'mic';
  const ready =
    c.isModelLoaded && (!needsApp || (c.allowed && target && !c.captureBusy));
  return (
    <form
      className="setup"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !h.locked)
          void h.start(title, c.audioSource, target, audio);
      }}
    >
      <div className="hero">
        <div>
          <h1>Yeni toplantı</h1>
          <p>Konuşmalar anında metne dönüşür.</p>
        </div>
        <div className="wave" aria-hidden>
          {[
            5, 9, 17, 29, 14, 7, 21, 39, 62, 44, 25, 12, 19, 34, 48, 27, 15, 8,
            14, 28, 18, 10, 5,
          ].map((height, i) => (
            <i key={i} style={{ height }} />
          ))}
        </div>
      </div>
      <fieldset disabled={h.locked}>
        <label>
          Toplantı adı <small>İsteğe bağlı</small>
          <input
            value={title}
            onChange={(e) => set(e.target.value)}
            placeholder="Örn. Haftalık ekip toplantısı"
            maxLength={140}
          />
        </label>
        <section>
          <b>Ses kaynağı</b>
          <div className="tiles">
            {(
              [
                ['both', MonitorSpeaker, 'Uygulama + mikrofon'],
                ['sck', Monitor, 'Yalnızca uygulama'],
                ['mic', Mic, 'Yalnızca mikrofon'],
              ] as const
            ).map(([v, Icon, label]) => (
              <button
                type="button"
                key={v}
                aria-pressed={c.audioSource === v}
                onClick={() => c.setAudioSource(v)}
              >
                <Icon size={22} />
                {label}
              </button>
            ))}
          </div>
          {needsApp && (
            <>
              <div className="row target">
                <select
                  aria-label="Dinlenecek uygulama"
                  value={target?.bundle_id || ''}
                  onChange={(e) => c.setSelectedAppBundleId(e.target.value)}
                >
                  <option value="">
                    {c.selectedAppBundleId && !target
                      ? 'Seçilen uygulama kapalı · Başka bir uygulama seç'
                      : 'Dinlenecek uygulamayı seç'}
                  </option>
                  {c.capturableApps.map((a) => (
                    <option key={a.bundle_id} value={a.bundle_id}>
                      {a.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={c.captureBusy}
                  onClick={c.refreshCapturableApps}
                >
                  <RefreshCw />
                  Yenile
                </button>
              </div>
              <small className="hint">{c.captureMessage}</small>
              {!c.allowed && !c.captureBusy && (
                <div className="row">
                  <button
                    type="button"
                    onClick={c.requestScreenCapturePermission}
                  >
                    macOS izni iste
                  </button>
                  <button type="button" onClick={c.openCaptureSettings}>
                    Sistem Ayarları
                  </button>
                </div>
              )}
              {target &&
                /Safari|Chrome|Edge|Firefox|Arc|Brave/.test(target.name) && (
                  <small>Tarayıcının tüm sekmelerinden ses alınabilir.</small>
                )}
            </>
          )}
        </section>
        <button
          type="button"
          className="toggle"
          role="switch"
          aria-checked={audio}
          onClick={() => keep(!audio)}
        >
          <HardDrive size={20} />
          <span>
            Ses kaydını sakla
            <small>
              {audio
                ? 'Metin ve ses bu Mac’te saklanır.'
                : 'Yalnızca metin bu Mac’te saklanır.'}
            </small>
          </span>
          <i />
        </button>
        {!c.isModelLoaded && (
          <button type="button" onClick={settings} disabled={c.isLoading}>
            {c.statusText}
          </button>
        )}
        <button className="primary start" disabled={!ready}>
          <AudioLines size={21} />
          Toplantıyı başlat
        </button>
      </fieldset>
      <div className="privacy">
        <ShieldCheck />
        Ses ve metin cihazında işlenir.
      </div>
    </form>
  );
}
export function Settings({ c, close }: { c: Config; close: () => void }) {
  const [terms, set] = useState(c.tinyTerms);
  const [enabled, toggle] = useState(c.diarizationEnabled);
  return (
    <>
      <h2>Ayarlar</h2>
      <p>Türkçe · TinyASR</p>
      <label>
        Özel kelimeler
        <textarea
          rows={4}
          placeholder="İsimleri ve terimleri virgülle ayır"
          value={terms}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <button
        className="toggle"
        role="switch"
        aria-checked={enabled}
        onClick={() => toggle(!enabled)}
      >
        <span>
          Konuşmacı ayrımı<small>Sortformer · En fazla 4 uzak konuşmacı</small>
        </span>
        <i />
      </button>
      <button
        className="primary"
        disabled={c.isLoading}
        onClick={() => {
          c.setTinyTerms(terms);
          c.setDiarizationEnabled(enabled);
          c.setIsModelLoaded(false);
          void c.loadModels(terms, enabled);
          close();
        }}
      >
        Kaydet ve uygula
      </button>
    </>
  );
}
