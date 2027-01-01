import { meetingDefault, type Language } from '../i18n';
import { errorMessage, msg, locale } from '../i18n';
import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AudioSource, CapturableApp } from '../types';

export function useTauriWhisper() {
  const [allowed, setAllowed] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isModelLoaded, setIsModelLoaded] = useState(false);
  const [statusText, setStatusText] = useState(msg('Modeller taranıyor...'));
  // Settings & Model Config
  const [tinyTerms, setTinyTerms] = useState(
    localStorage.getItem('terms') || '',
  );
  const [diarizationEnabled, setDiarizationEnabled] = useState(
    (localStorage.getItem('diarization') ?? localStorage.getItem('sortformer')) !== 'off',
  );
  const [audioSource, setAudioSource] = useState<AudioSource>(
    () => (localStorage.getItem('lastSource') as AudioSource) || 'sck',
  );
  const [selectedAppBundleId, setSelectedAppBundleId] = useState(
    localStorage.getItem('lastBundle') || '',
  );
  const [capturableApps, setCapturableApps] = useState<CapturableApp[]>([]);
  const [captureMessage, setCaptureMessage] = useState('');
  const [captureBusy, setCaptureBusy] = useState(false);
  const capturePending = useRef(false);
  const checkCapture = useCallback(
    async (action: 'refresh' | 'request' | 'settings') => {
      if (capturePending.current) return;
      if (!isTauri()) {
        setCaptureMessage(
          msg(
            'Bu özellik yalnızca macOS masaüstü uygulamasında kullanılabilir.',
          ),
        );
        return;
      }
      capturePending.current = true;
      setCaptureBusy(true);
      setCaptureMessage(
        action === 'settings'
          ? msg('Sistem Ayarları açılıyor…')
          : action === 'request'
            ? msg('macOS izni bekleniyor…')
            : msg('İzin ve uygulamalar kontrol ediliyor…'),
      );
      try {
        if (action === 'settings') {
          await invoke('open_capture_settings');
          setCaptureMessage(
            msg(
              'Whisper Meeting Assistant için izni açın. Gerekirse uygulamayı tamamen kapatıp yeniden açın.',
            ),
          );
          return;
        }
        const allowed =
          (await invoke<boolean>(
            'plugin:whisper-core|check_screen_capture_permission',
          )) ||
          (action === 'request' &&
            (await invoke<boolean>(
              'plugin:whisper-core|request_screen_capture_permission',
            )));
        let apps = await invoke<CapturableApp[]>('running_audio_apps');
        let warning = '';
        if (allowed) {
          try {
            const available = await invoke<CapturableApp[]>(
              'plugin:whisper-core|list_capturable_apps',
            );
            if (available.length) {
              const ids = new Set(available.map((a) => a.bundle_id));
              const visible = apps.filter((a) => ids.has(a.bundle_id));
              apps = visible.length ? visible : available;
            } else {
              warning = msg(
                'ScreenCaptureKit boş liste döndürdü. Açık uygulamalar gösteriliyor.',
              );
            }
          } catch (err) {
            warning = `${msg('Açık uygulamalar gösteriliyor. Yakalama listesi alınamadı. ')}${errorMessage(err)}`;
          }
        }
        const unique = [
          ...new Map(
            apps
              .filter((a) => a.bundle_id && a.name)
              .map((a) => [a.bundle_id, a]),
          ).values(),
        ];
        setCapturableApps(unique);
        setAllowed(allowed);
        if (!allowed) {
          setCaptureMessage(
            `${msg('Açık uygulamalar gösteriliyor. Bu kopyanın kayıt izni henüz doğrulanmadı. Sistem Ayarları’nda Whisper Meeting Assistant’ı etkinleştirin ve uygulamayı yeniden açın. · ')}${new Date().toLocaleTimeString(locale())}`,
          );
        } else if (warning) {
          setCaptureMessage(warning);
        } else
          setCaptureMessage(
            unique.length
              ? `${msg('İzin açık · ')}${unique.length}${msg(' uygulama bulundu · ')}${new Date().toLocaleTimeString(locale())}`
              : msg(
                  'İzin açık. Dinlemek istediğiniz uygulamayı başlatıp Yenile’ye basın.',
                ),
          );
      } catch (err) {
        if (action !== 'settings') {
          setCapturableApps([]);
          setAllowed(false);
        }
        setCaptureMessage(
          `${msg('İşlem tamamlanamadı. ')}${errorMessage(err)}`,
        );
      } finally {
        capturePending.current = false;
        setCaptureBusy(false);
      }
    },
    [],
  );
  const refreshCapturableApps = useCallback(
    () => checkCapture('refresh'),
    [checkCapture],
  );
  const requestScreenCapturePermission = useCallback(
    () => checkCapture('request'),
    [checkCapture],
  );
  const openCaptureSettings = useCallback(
    () => checkCapture('settings'),
    [checkCapture],
  );

  const loaded = useRef<Language>();
  async function ensureLanguage(language: Language) {
    if (loaded.current === language) return;
    try {
      await invoke('load_meeting_models', {
        language,
        terms: tinyTerms,
        enabled: null,
      });
      loaded.current = language;
    } catch (e) {
      throw Error(msg('Toplantı dili değiştirilemedi. ') + errorMessage(e));
    }
  }
  const loadModels = useCallback(async (terms: string, enabled: boolean) => {
    setIsLoading(true);
    setStatusText(msg('Modeller hazırlanıyor…'));
    try {
      const language = meetingDefault();
      await invoke('load_meeting_models', { terms, enabled, language });
      loaded.current = language;
      localStorage.setItem('terms', terms);
      localStorage.setItem('diarization', enabled ? 'on' : 'off');
      setIsModelLoaded(true);
      setStatusText(msg('Model hazır'));
    } catch (err) {
      setStatusText(
        msg('Paket içindeki modeller yüklenemedi. ') + errorMessage(err),
      );
      setIsModelLoaded(false);
    } finally {
      setIsLoading(false);
    }
  }, []);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void loadModels(tinyTerms, diarizationEnabled);
  }, [tinyTerms, diarizationEnabled, loadModels]);
  return {
    allowed,
    captureMessage,
    captureBusy,
    refreshCapturableApps,
    requestScreenCapturePermission,
    openCaptureSettings,
    ensureLanguage,
    loadModels,
    isLoading,
    isModelLoaded,
    statusText,
    tinyTerms,
    setTinyTerms,
    diarizationEnabled,
    setDiarizationEnabled,
    audioSource,
    setAudioSource,
    capturableApps,
    selectedAppBundleId,
    setSelectedAppBundleId,
    setIsModelLoaded,
  };
}
