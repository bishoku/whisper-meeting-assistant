import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { tr } from '../services/memory';
import type { AudioChannel, AudioSource, CapturableApp } from '../types';

export function useProtection(
  active: boolean,
  blocked: () => void,
  report: (e: string) => void,
) {
  const handler = useRef(blocked);
  handler.current = blocked;
  useEffect(() => {
    const off = listen('close-blocked', () => handler.current());
    return () => {
      void off.then((remove) => remove());
    };
  }, []);
  useLayoutEffect(() => {
    void invoke('protect_session', { active }).catch(() =>
      report(
        tr(
          'Kapanış koruması etkinleştirilemedi.',
          'Could not update quit protection.',
        ),
      ),
    );
  }, [active, report]);
}

export function signalState(now: number, last: number, sound: number) {
  if (now - last >= 10000) return 'missing';
  if (now - sound >= 60000) return 'quiet';
  return 'ok';
}

export function useCaptureHealth(source?: AudioSource, bundle?: string) {
  const [message, set] = useState('');
  useEffect(() => {
    set('');
    if (!source) return;
    const channels: AudioChannel[] =
      source === 'both'
        ? ['Mic', 'System']
        : [source === 'mic' ? 'Mic' : 'System'];
    const start = Date.now();
    const data = { Mic: start, System: start },
      sound = { ...data };
    let disposed = false,
      closed = false,
      checking = false;
    const listener = listen<[AudioChannel, number]>(
      'whisper-core-level',
      ({ payload: [channel, value] }) => {
        data[channel] = Date.now();
        if (value) sound[channel] = data[channel];
      },
    );
    const timer = setInterval(async () => {
      if (bundle && source !== 'mic' && !checking) {
        checking = true;
        try {
          const apps = await invoke<CapturableApp[]>('running_audio_apps');
          closed = !apps.some((a) => a.bundle_id === bundle);
        } catch {
          /* Heartbeat monitoring remains available. */
        } finally {
          checking = false;
        }
      }
      if (disposed) return;
      const warnings = channels.map((channel) => {
        if (channel === 'System' && closed)
          return tr(
            'Ses kaynağı olan uygulama kapandı.',
            'The captured app has closed.',
          );
        const name =
          channel === 'Mic'
            ? tr('Mikrofon', 'Microphone')
            : tr('Uygulama', 'App');
        const state = signalState(Date.now(), data[channel], sound[channel]);
        if (state === 'missing')
          return (
            name +
            tr(
              ' · 10 saniyedir ses verisi gelmiyor. Kaynağı kontrol et.',
              ' · No audio data for 10 seconds. Check the source.',
            )
          );
        if (state === 'quiet')
          return (
            name + tr(' · Bir dakikadır sessiz.', ' · Silent for one minute.')
          );
        return '';
      });
      set(warnings.filter(Boolean).join(' '));
    }, 3000);
    return () => {
      disposed = true;
      clearInterval(timer);
      void listener.then((off) => off());
    };
  }, [source, bundle]);
  return message;
}
