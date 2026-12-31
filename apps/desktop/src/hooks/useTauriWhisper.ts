import { useState, useEffect, useRef, useCallback } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { AudioSource, CapturableApp } from '../types';

export function useTauriWhisper() {
  const [allowed, setAllowed] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isModelLoaded, setIsModelLoaded] = useState(false);
  const [statusText, setStatusText] = useState('Modeller taranıyor...');
  // Settings & Model Config
  const [tinyTerms, setTinyTerms] = useState(
    localStorage.getItem('terms') || '',
  );
  const [diarizationEnabled, setDiarizationEnabled] = useState(
    localStorage.getItem('sortformer') !== 'off',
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
          'Bu özellik yalnızca macOS masaüstü uygulamasında kullanılabilir.',
        );
        return;
      }
      capturePending.current = true;
      setCaptureBusy(true);
      setCaptureMessage(
        action === 'settings'
          ? 'Sistem Ayarları açılıyor…'
          : action === 'request'
            ? 'macOS izni bekleniyor…'
            : 'İzin ve uygulamalar kontrol ediliyor…',
      );
      try {
        if (action === 'settings') {
          await invoke('open_capture_settings');
          setCaptureMessage(
            'Whisper Meeting Assistant için izni açın. Gerekirse uygulamayı tamamen kapatıp yeniden açın.',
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
              warning =
                'ScreenCaptureKit boş liste döndürdü. Açık uygulamalar gösteriliyor.';
            }
          } catch (err) {
            warning = `Açık uygulamalar gösteriliyor. Yakalama listesi alınamadı. ${String(err)}`;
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
            `Açık uygulamalar gösteriliyor. Bu kopyanın kayıt izni henüz doğrulanmadı. Sistem Ayarları’nda Whisper Meeting Assistant’ı etkinleştirin ve uygulamayı yeniden açın. · ${new Date().toLocaleTimeString('tr-TR')}`,
          );
        } else if (warning) {
          setCaptureMessage(warning);
        } else
          setCaptureMessage(
            unique.length
              ? `İzin açık · ${unique.length} uygulama bulundu · ${new Date().toLocaleTimeString('tr-TR')}`
              : 'İzin açık. Dinlemek istediğiniz uygulamayı başlatıp Yenile’ye basın.',
          );
      } catch (err) {
        if (action !== 'settings') {
          setCapturableApps([]);
          setAllowed(false);
        }
        setCaptureMessage(`İşlem tamamlanamadı. ${String(err)}`);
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

  const loadModels = useCallback(async (terms: string, enabled: boolean) => {
    setIsLoading(true);
    setStatusText('Modeller hazırlanıyor…');
    try {
      await invoke('load_meeting_models', { terms, enabled });
      localStorage.setItem('terms', terms);
      localStorage.setItem('sortformer', enabled ? 'on' : 'off');
      setIsModelLoaded(true);
      setStatusText('Model hazır');
    } catch (err) {
      setStatusText('Paket içindeki modeller yüklenemedi. ' + String(err));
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
