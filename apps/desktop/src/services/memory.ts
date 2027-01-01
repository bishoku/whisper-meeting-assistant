import { llm, type Stream } from './llm';
import { invoke } from '@tauri-apps/api/core';
import { appLanguage } from '../i18n';
import type { Provider } from '../components/Notes';
import type { Meeting } from '../types';
import { outputLanguage } from './outputLanguage';

export const tr = (turkish: string, english: string) =>
  appLanguage() === 'en' ? english : turkish;
export type Hit = {
  meeting: string;
  title: string;
  date: string;
  kind: string;
  index: number;
  at: number;
  speaker: string;
  text: string;
};
export type Turn = {
  question: string;
  answer: string;
  refs: string[];
  sources: Hit[];
  log: string[];
  tokens: number;
  seconds: number;
  provider: string;
  model: string;
  base: string;
};
export function included(m: Meeting) {
  return !m.data.memoryOff && !m.interrupted && !m.deletionPending;
}
let release: ReturnType<typeof setTimeout> | undefined;
export function releaseLater() {
  clearTimeout(release);
  release = setTimeout(() => {
    void invoke('memory_sync', { action: 'idle' }).catch(() => {});
  }, 90000);
}
export function lookup(
  allowed: string[],
  op: string,
  args: Record<string, unknown>,
) {
  releaseLater();
  return invoke<Hit[]>('memory_query', { allowed, op, args });
}
type Options = {
  provider: Provider;
  allowed: string[];
  current?: Meeting;
  question: string;
  previous: Turn[];
  stream?: Stream;
  signal: AbortSignal;
  progress: (log: string[]) => void;
};

export function research({
  provider: p,
  allowed,
  current,
  question,
  previous,
  signal,
  progress,
  stream,
}: Options) {
  releaseLater();
  return llm<Turn>(
    {
      kind: 'archive',
      providerId: p.id,
      base: p.base,
      model: p.model,
      allowed,
      meetingId: current?.id,
      question,
      previous: previous.slice(-12),
      today: new Date().toISOString().slice(0, 10),
      language: outputLanguage('live', current?.data.language ?? appLanguage()),
      current: current
        ? {
            title: current.data.title,
            analysis: JSON.stringify(current.snapshot ?? {}).slice(0, 3500),
            recent: current.data.segments
              .slice(-12)
              .map((s) => [
                current.data.names[s.speaker_id] || s.speaker_id,
                s.text.slice(0, 400),
              ]),
          }
        : null,
    },
    signal,
    stream,
    (e) => {
      if (e.log) progress(e.log);
    },
  );
}
