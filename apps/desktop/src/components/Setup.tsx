import { AudioImport, useAudioFile } from './AudioImport';
import { FileUp } from 'lucide-react';
import { tr } from '../services/memory';
import { meetingDefault, type Language } from '../i18n';
import { OutputLanguage, SpeechLanguage } from './OutputLanguage';
import { msg } from '../i18n';
import { AssistantSetup } from './Assistant';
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
  configure,
}: {
  c: Config;
  h: ReturnType<typeof useMeetings>;
  settings: () => void;
  configure: () => void;
}) {
  const [title, set] = useState('');
  const [override, change] = useState<Language>();
  const speech = override ?? meetingDefault();
  const [audio, keep] = useState(false);
  const input = useAudioFile(h);
  if (input.file)
    return (
      <AudioImport
        key={input.file.token}
        file={input.file}
        h={h}
        back={input.back}
        choose={() => input.choose()}
        language={speech}
        keep={audio}
        ready={c.isModelLoaded && !c.isLoading}
      />
    );
  const target = c.capturableApps.find(
    (a) => a.bundle_id === c.selectedAppBundleId,
  );
  const needsApp = c.audioSource !== 'mic';
  const missingProvider = h.assistant.plan.enabled && !h.assistant.provider;
  const blocker = !c.isModelLoaded
    ? 'model'
    : needsApp && c.captureBusy
      ? 'loading'
      : needsApp && !c.allowed
        ? 'permission'
        : needsApp && !target
          ? 'target'
          : missingProvider
            ? 'provider'
            : '';
  const ready = !blocker;
  const reasons = {
    model: c.isLoading
      ? msg('Hazırlanıyor…')
      : tr('Konuşma modeli yüklenemedi.', 'Speech model could not load.'),
    loading: tr('Uygulamalar kontrol ediliyor…', 'Checking applications…'),
    permission: tr(
      'Uygulama sesi için macOS izni gerekiyor.',
      'Allow app audio capture in macOS.',
    ),
    target: tr(
      'Sesini almak istediğin uygulamayı seç.',
      'Choose an app to capture.',
    ),
    provider: tr(
      'Canlı Asistan için sağlayıcı seç.',
      'Select a provider for Live Assistant.',
    ),
    '': msg('Yazıya dökme bu Mac’te çalışır.'),
  };
  return (
    <form
      className="setup"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready && !h.locked)
          void h.start(title, c.audioSource, target, audio, speech);
      }}
    >
      <div className="setupBody">
        <div className="hero">
          <div>
            <h1>{msg('Yeni toplantı')}</h1>
            <p>{msg('Konuşmalar anında metne dönüşür.')}</p>
          </div>
          <button
            className="importButton"
            type="button"
            disabled={h.locked}
            onClick={() => input.choose()}
          >
            <FileUp size={18} />
            <span>
              {tr('Ses içe aktar', 'Import audio')}
              <small>
                {tr('Seç veya sürükle', 'Choose or drop')} · WAV, M4A, MP3
              </small>
            </span>
          </button>
        </div>
        <fieldset disabled={h.locked}>
          <div className="meetingFields">
            <label>
              {msg('Toplantı adı')} <small>{msg('İsteğe bağlı')}</small>
              <input
                value={title}
                onChange={(e) => set(e.target.value)}
                placeholder={msg('Örn. Haftalık ekip toplantısı')}
                maxLength={140}
              />
            </label>
            <SpeechLanguage value={speech} change={change} />
          </div>
          <section>
            <b>{msg('Ses kaynağı')}</b>
            <div className="tiles">
              {(
                [
                  ['both', MonitorSpeaker, msg('Uygulama + mikrofon')],
                  ['sck', Monitor, msg('Yalnızca uygulama')],
                  ['mic', Mic, msg('Yalnızca mikrofon')],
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
                    id="captureTarget"
                    aria-label={msg('Dinlenecek uygulama')}
                    value={target?.bundle_id || ''}
                    onChange={(e) => c.setSelectedAppBundleId(e.target.value)}
                  >
                    <option value="">
                      {c.selectedAppBundleId && !target
                        ? msg(
                            'Seçilen uygulama kapalı · Başka bir uygulama seç',
                          )
                        : msg('Dinlenecek uygulamayı seç')}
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
                    {msg('Yenile')}
                  </button>
                </div>
                <small className="hint">{c.captureMessage}</small>
                {!c.allowed && !c.captureBusy && (
                  <div className="row">
                    <button type="button" onClick={c.openCaptureSettings}>
                      {msg('Sistem Ayarları')}
                    </button>
                  </div>
                )}
                {target &&
                  /Safari|Chrome|Edge|Firefox|Arc|Brave/.test(target.name) && (
                    <small>
                      {msg('Tarayıcının tüm sekmelerinden ses alınabilir.')}
                    </small>
                  )}
              </>
            )}
          </section>
          <div
            className={
              h.assistant.plan.enabled ? 'expandedOptions' : 'meetingOptions'
            }
          >
            <button
              type="button"
              className="toggle"
              role="switch"
              aria-checked={audio}
              onClick={() => keep(!audio)}
            >
              <HardDrive size={20} />
              <span>
                {msg('Ses kaydını sakla')}
                <small>
                  {audio
                    ? msg('Metin ve ses bu Mac’te saklanır.')
                    : msg('Yalnızca metin bu Mac’te saklanır.')}
                </small>
              </span>
              <i />
            </button>
            <AssistantSetup
              title={title}
              a={h.assistant}
              items={h.items}
              configure={configure}
            />
          </div>
          {!c.isModelLoaded && !c.isLoading && (
            <small className="hint">{c.statusText}</small>
          )}
        </fieldset>
      </div>
      <div className="startArea">
        <div className="startHint" role="status" id="startHint">
          {!blocker && <ShieldCheck size={15} />}
          {reasons[blocker]}
          {blocker === 'model' && !c.isLoading && (
            <button type="button" onClick={settings}>
              {msg('Ayarları aç')}
            </button>
          )}
          {blocker === 'target' && (
            <button
              type="button"
              onClick={() => document.getElementById('captureTarget')?.focus()}
            >
              {tr('Uygulama seç', 'Choose app')}
            </button>
          )}
          {blocker === 'permission' && (
            <button type="button" onClick={c.requestScreenCapturePermission}>
              {msg('macOS izni iste')}
            </button>
          )}
          {blocker === 'provider' && (
            <button
              type="button"
              onClick={() => h.assistant.change({ enabled: false })}
            >
              {tr('Asistansız devam et', 'Continue without assistant')}
            </button>
          )}
        </div>
        <button
          className="primary start"
          disabled={!ready || h.locked}
          aria-describedby="startHint"
        >
          <AudioLines size={21} />
          {msg('Toplantıyı başlat')}
        </button>
      </div>
    </form>
  );
}
export function Settings({ c, close }: { c: Config; close: () => void }) {
  const [terms, set] = useState(c.tinyTerms);
  const [enabled, toggle] = useState(c.diarizationEnabled);
  return (
    <>
      <OutputLanguage target="speech" />
      <small>
        TinyASR · {msg('Konuşulan dili seç. Bu seçim arayüzü değiştirmez.')}
      </small>
      <label>
        {msg('Özel kelimeler')}
        <textarea
          rows={4}
          placeholder={msg('İsimleri ve terimleri virgülle ayır')}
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
          {msg('Konuşmacı ayrımı')}
          <small>{msg('Nemotron 3 · En fazla 8 uzak konuşmacı')}</small>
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
        {msg('Kaydet ve uygula')}
      </button>
    </>
  );
}
