import { errorMessage, msg } from '../i18n';
import { useEffect, useReducer, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import type { Meeting } from '../types';
import type { Provider } from '../components/Notes';
import {
  makePlan,
  Session,
  type Plan,
  type Snapshot,
} from '../services/assistant';

export function useAssistant(
  items: Meeting[],
  draft: { current: Meeting | null },
  update: (id: string, value: Snapshot | null) => void,
  report: (error: string) => void,
) {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [plan, setPlan] = useState(makePlan);
  const [session, setSession] = useState<Session>();
  const [open, show] = useState(false);
  const [saving, setSaving] = useState<string[]>([]);
  const [tab, setTab] = useState(0);
  const [, redraw] = useReducer((n) => n + 1, 0);
  const running = useRef<Session>();
  async function reload() {
    try {
      const result = await invoke<{ providers: Provider[] }>('note_settings');
      setProviders(result.providers);
    } catch (e) {
      report(errorMessage(e));
    }
  }

  const provider =
    providers.find((p) => p.id === plan.providerId) ??
    (!plan.providerId ? providers[0] : undefined);
  function change(patch: Partial<Plan>) {
    setPlan((old) => ({ ...old, ...patch }));
  }
  function enable() {
    if (!provider) return;
    const s = new Session(
      { ...plan, providerId: provider.id, enabled: true },
      provider,
      items,
      redraw,
    );
    running.current = s;
    setSession(s);
    show(true);
    setTab(0);
  }
  function start() {
    if (plan.enabled && provider) enable();
  }
  useEffect(() => {
    if (!session || !session.plan.interval || !session.active) return;
    const timer = setInterval(() => {
      if (draft.current && session === running.current)
        void session.run(draft.current, 'timer');
    }, session.plan.interval * 1000);
    return () => clearInterval(timer);
  }, [session, session?.paused, session?.disabled, session?.plan.interval]);
  async function persist(id: string, snapshot: Snapshot | null) {
    await invoke('save_snapshot', { id, snapshot });
    update(id, snapshot);
  }
  // Keep the latest completed analysis available after an interrupted recording.
  const checkpoint = useRef(Promise.resolve());
  const snapshot = session?.snapshot;
  useEffect(() => {
    const id = draft.current?.id;
    if (!id || !snapshot || session !== running.current) return;
    checkpoint.current = checkpoint.current
      .then(async () => {
        await invoke('save_snapshot', { id, snapshot });
      })
      .catch((e) => report(msg('Analiz kaydedilemedi. ') + errorMessage(e)));
  }, [session, snapshot]);
  function done(m: Meeting) {
    const s = running.current;
    running.current = undefined;
    setSession(undefined);
    show(false);
    setPlan(makePlan());
    if (!s) return;
    setSaving((ids) => [...ids, m.id]);
    void (async () => {
      const initial = s.snapshot;
      await checkpoint.current;
      if (initial)
        await persist(m.id, initial).catch((e) =>
          report(msg('Analiz kaydedilemedi. ') + errorMessage(e)),
        );
      await s.finish(m);
      if (s.snapshot && s.snapshot !== initial) await persist(m.id, s.snapshot);
      if (s.error && s.active) report(m.data.title + ' · ' + s.error);
    })()
      .catch((e) => report(msg('Analiz kaydedilemedi. ') + errorMessage(e)))
      .finally(() => setSaving((ids) => ids.filter((id) => id !== m.id)));
  }
  return {
    plan,
    provider,
    providers,
    change,
    reload,
    start,
    enable,
    session,
    open,
    show,
    tab,
    setTab,
    saving,
    done,
    stopTimer: () => running.current?.stopTimer(),
    skip: (lines: Meeting['data']['segments']) => running.current?.skip(lines),
    async remove(id: string) {
      if (!saving.includes(id))
        try {
          await persist(id, null);
        } catch (e) {
          report(errorMessage(e));
        }
    },
  };
}
export type Assistant = ReturnType<typeof useAssistant>;
