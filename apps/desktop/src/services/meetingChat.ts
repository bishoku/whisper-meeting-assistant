import { llm, type Stream } from './llm';
import { msg } from '../i18n';

import type { Provider } from '../components/Notes';
import type { Meeting } from '../types';

import { outputLanguage } from './outputLanguage';

export type Mode = 'auto' | 'json' | 'snapshot' | 'full';
export type Source = { id: number; at: number; end: number };
export type Turn = {
  id: string;
  question: string;
  answer: string;
  createdAt: string;
  providerId: string;
  base: string;
  provider: string;
  model: string;
  mode: Mode;
  sources: Source[];
  tools: string[];
  duration: number;
  tokens: number;
  estimated: boolean;
  snapshot: boolean;
  notes: boolean;
  total: number;
};
export const toolLabels: Record<string, string> = {
  get search_transcript() {
    return msg('Metin araması');
  },
  get get_time_range() {
    return msg('Zaman aralığı');
  },
  get get_speaker_segments() {
    return msg('Konuşmacı');
  },
  get get_context() {
    return msg('Konuşma bağlamı');
  },
  get get_meeting_stats() {
    return msg('Katılım istatistikleri');
  },
  get get_topic_timeline() {
    return msg('Konu akışı');
  },
};
export function resolveSource(m: Meeting, r: Source) {
  const line = m.data.segments[r.id - 1];
  return line && line.start_ms === r.at && line.end_ms === r.end
    ? line
    : undefined;
}
export class Unsupported extends Error {}
export async function askMeeting(
  m: Meeting,
  p: Provider,
  question: string,
  mode: Mode,
  history: Turn[],
  includeNotes: boolean,
  status: (message: string) => void,
  signal: AbortSignal,
  stream?: Stream,
): Promise<Turn> {
  try {
    const turn = await llm<Turn>(
      {
        kind: 'meeting',
        meetingId: m.id,
        providerId: p.id,
        base: p.base,
        model: p.model,
        question,
        mode,
        includeNotes,
        previous: history.slice(-20),
        language: outputLanguage('live', m.data.language),
      },
      signal,
      stream,
      (e) => {
        if (e.tool)
          status((toolLabels[e.tool] || msg('Sorgu')) + ' · ' + e.count + '/4');
      },
    );
    return { ...turn, createdAt: new Date().toISOString() };
  } catch (e) {
    if (String(e).includes('TOOL_REQUEST_REJECTED'))
      throw new Unsupported(
        msg(
          'Sağlayıcı araçlı isteği reddetti. JSON modunu deneyebilir veya tam metin kullanımını onaylayabilirsin.',
        ),
      );
    throw e;
  }
}
