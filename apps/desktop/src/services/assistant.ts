import { toolMarkup, toolFailure } from './toolReply';
import { errorMessage, msg } from '../i18n';
import { outputLanguage } from './outputLanguage';
import { llm } from './llm';
import type { Provider } from '../components/Notes';
import type { Meeting, RecordingTranscriptSegment as Segment } from '../types';
import { speaker } from './meetingStorage';

const legacyPrompt =
  'Act as a real-time meeting assistant. Track the objective and progress, distinguish confirmed decisions from proposals, and identify unresolved questions, risks and contradictions. Do not invent evidence. Remove issues that have been resolved. Suggest at most three specific, useful questions. Keep output short and actionable.';
export const defaults = {
  providerId: '',
  interval: 60,
  auto: false,
  prompt:
    'Act as a real-time meeting assistant. Maintain a concise cumulative record from the start of the meeting. Track objectives and progress. Distinguish confirmed decisions from proposals. Preserve earlier decisions, actions and topics across topic changes. Resolve open issues only when supported by evidence. Identify risks and contradictions. Suggest at most three useful questions. Never invent evidence.',
};
export type Preferences = typeof defaults;
export function preferences(): Preferences {
  try {
    const saved = JSON.parse(localStorage.getItem('liveAssistant') || '{}');
    if (saved?.prompt === legacyPrompt) delete saved.prompt;
    return {
      ...defaults,
      ...saved,
    };
  } catch {
    return { ...defaults };
  }
}
export interface Plan extends Preferences {
  enabled: boolean;
  objective: string;
  minutes: number;
  links: string[];
}
export const makePlan = (): Plan => {
  const prefs = preferences();
  return {
    ...prefs,
    enabled: prefs.auto,
    objective: '',
    minutes: 0,
    links: [],
  };
};
export const labels = {
  get topics() {
    return msg('Görüşülen konular');
  },
  get goals() {
    return msg('Hedefler');
  },
  get clarifications() {
    return msg('Netleştirilmeli');
  },
  get questions() {
    return msg('Sorabileceğin sorular');
  },
  get risks() {
    return msg('Riskler');
  },
  get contradictions() {
    return msg('Olası çelişkiler');
  },
  get carry() {
    return msg('Geçmişten açık kalanlar');
  },
  get pending() {
    return msg('Karar bekleyenler');
  },
  get decisions() {
    return msg('Alınan kararlar');
  },
  get actions() {
    return msg('Aksiyonlar');
  },
};
export type Group = keyof typeof labels;
export type Point = {
  text: string;
  at?: number;
  owner?: string;
  due?: string;
  done?: boolean;
};
export type Analysis = {
  summary: string;
  topic: string;
  closing: string;
} & Record<Group, Point[]>;
type Reference = { title: string; date: string };
export type Snapshot = Analysis & {
  version: 1;
  generatedAt: string;
  analyzedUntilMs: number;
  count: number;
  objective: string;
  minutes: number;
  tokens: number;
  estimated: boolean;
  provider: string;
  references: Reference[];
};
const groups = Object.keys(labels) as Group[];
const normalized = (s: string) =>
  s.toLocaleLowerCase('tr-TR').replace(/[^\p{L}\p{N}]/gu, '');
function clean(s: unknown) {
  return typeof s === 'string' ? s.trim() : '';
}
export function parseAnalysis(
  text: string,
  valid: Set<number>,
  hidden: string[],
  previous?: Snapshot,
): Analysis {
  const invalid = Error(
    msg('Model geçerli bir analiz döndürmedi. Son başarılı analiz korundu.'),
  );
  let raw;
  try {
    raw = JSON.parse(
      text
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```$/, ''),
    );
  } catch {
    throw invalid;
  }
  if (!clean(raw?.summary) || !groups.some((k) => Array.isArray(raw[k])))
    throw invalid;
  const state = {
    summary: clean(raw.summary),
    topic: clean(raw.topic),
    closing: clean(raw.closing),
  } as Analysis;
  for (const k of groups) {
    if (previous && !(k in raw)) {
      state[k] = previous[k];
      continue;
    }
    if (raw[k] !== undefined && !Array.isArray(raw[k])) throw invalid;
    const seen = new Set(hidden.map(normalized));
    state[k] = [];
    for (const item of raw[k] ?? []) {
      const value = clean(typeof item === 'string' ? item : item?.text);
      if (!value) throw invalid;
      const key = normalized(value);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      state[k].push({
        text: value,
        at: valid.has(item.at) ? item.at : undefined,
        owner: k === 'actions' ? clean(item.owner) : undefined,
        due: k === 'actions' ? clean(item.due) : undefined,
        done: (k === 'goals' || k === 'actions') && item.done === true,
      });
      if (k === 'questions' && state[k].length >= 3) break;
    }
  }
  return state;
}
// Explicit allowlist: never pass an archived meeting, its transcript, notes or nested sources to a provider.
export function contextFor(plan: Plan, items: Meeting[]) {
  const related = plan.links
    .map((id) =>
      items.find(
        (m) =>
          m.id === id &&
          !m.data.memoryOff &&
          m.snapshot?.version === 1 &&
          !m.deletionPending &&
          !m.interrupted,
      ),
    )
    .filter((m): m is Meeting => !!m);
  return related.map((m) => {
    const s = m.snapshot!;
    const lines = [
      s.summary,
      ...(
        [
          'pending',
          'actions',
          'decisions',
          'clarifications',
          'questions',
          'risks',
        ] as Group[]
      ).flatMap((k) =>
        s[k].map((p) =>
          [labels[k], p.text, p.owner, p.due, p.done ? msg('Tamamlandı') : '']
            .filter(Boolean)
            .join(' · '),
        ),
      ),
    ];
    return {
      title: m.data.title,
      date: m.data.createdAt,
      analysis: lines.join('\n'),
    };
  });
}
type Reply = { text: string; tokens?: number; estimated?: boolean };
type Chat = { question: string; answer: string };
type Call = (input: {
  providerId: string;
  base: string;
  model: string;
  prompt: string;
  language: string;
  payload: object;
}) => Promise<Reply>;
const segmentKey = (s: Segment) =>
  JSON.stringify([s.start_ms, s.end_ms, s.text]);
export class Session {
  snapshot?: Snapshot;
  paused = false;
  disabled = false;
  busy = '';
  startedAt = 0;
  elapsed = 0;
  error = '';
  streaming = '';
  chat: Chat[] = [];
  tokens = 0;
  estimated = false;
  hidden: string[] = [];
  private covered = new Set<string>();
  private excluded = new Set<string>();
  private pending?: Promise<void>;
  private revision = 0;
  private stopping = false;
  private chatController?: AbortController;
  get chatting() {
    return !!this.chatController;
  }
  get referenceCount() {
    return this.related.length;
  }
  cancelChat() {
    if (!this.chatController) return;
    this.revision++;
    this.chatController.abort();
  }
  private language?: string;
  private related: ReturnType<typeof contextFor>;
  constructor(
    public plan: Plan,
    public provider: Provider,
    items: Meeting[],
    private changed: () => void,
    private call?: Call,
  ) {
    this.related = contextFor(plan, items);
  }
  get active() {
    return !this.paused && !this.disabled;
  }
  recent(m: Meeting) {
    return m.data.segments
      .filter((s) => !this.excluded.has(segmentKey(s)))
      .slice(-12);
  }
  skip(lines: Segment[]) {
    if (!this.active)
      lines.forEach((s) => {
        if (!this.covered.has(segmentKey(s))) this.excluded.add(segmentKey(s));
      });
  }
  pause(paused: boolean, disabled = false) {
    this.revision++;
    this.paused = paused;
    this.disabled = disabled;
    this.error = '';
    this.changed();
  }
  hide(text: string) {
    this.hidden.push(text);
    if (this.snapshot) {
      this.snapshot = { ...this.snapshot };
      for (const k of groups)
        this.snapshot[k] = this.snapshot[k].filter((p) => p.text !== text);
    }
    this.changed();
  }
  stopTimer() {
    this.stopping = true;
  }
  async finish(m: Meeting) {
    this.stopTimer();
    await this.pending;
    if (this.active && this.plan.interval > 0) await this.run(m, 'final');
  }
  run(
    m: Meeting,
    kind: 'timer' | 'manual' | 'closing' | 'chat' | 'final',
    question = '',
  ) {
    if (!this.active || this.pending || (this.stopping && kind !== 'final'))
      return;
    const eligible = m.data.segments.filter(
      (s) => !this.excluded.has(segmentKey(s)),
    );
    const fresh = eligible.filter((s) => !this.covered.has(segmentKey(s)));
    const asking = kind === 'chat';
    if (!fresh.length && (kind === 'timer' || kind === 'final')) return;
    if (!eligible.length && !asking) {
      this.error = msg('Kesinleşmiş konuşma bekleniyor.');
      this.changed();
      return;
    }
    const revision = this.revision;
    const previous = this.snapshot;
    const nearEnd =
      this.plan.minutes > 0 &&
      m.data.durationMs >= (this.plan.minutes - 5) * 60000;
    const row = (s: Segment) => [s.start_ms, speaker(m, s.speaker_id), s.text];
    const prior = eligible.filter((s) => this.covered.has(segmentKey(s)));
    const language = (this.language ??= outputLanguage(
      'live',
      m.data.language,
    ));
    const state =
      previous &&
      Object.fromEntries(
        (['summary', 'topic', 'closing', ...groups] as (keyof Analysis)[]).map(
          (k) => [k, previous[k]],
        ),
      );
    const payload = {
      transcriptLanguage: m.data.language === 'en' ? 'English' : 'Turkish',
      objective: this.plan.objective,
      related: this.related,
      previous: state,
      recent: prior.slice(-3).map(row),
      newLines: fresh.map(row),
      closing: kind === 'closing' || nearEnd || !!previous?.closing,
      hidden: this.hidden.slice(-30),
      ...(asking ? { question, conversation: this.chat.slice(-5) } : {}),
    };
    const user = JSON.stringify(payload);
    if (asking) this.chatController = new AbortController();
    this.startedAt = Date.now();
    this.busy = asking
      ? msg('Yanıt hazırlanıyor…')
      : msg('Analiz güncelleniyor…');
    this.error = '';
    this.changed();
    this.pending = (async () => {
      try {
        const { id, base, model, name } = this.provider;
        const input = {
          kind: 'live',
          providerId: id,
          base,
          model,
          prompt: this.plan.prompt,
          language,
          payload,
        };
        const { text, tokens, estimated } = await (this.call
          ? this.call(input)
          : llm<Reply>(input, this.chatController?.signal, (t) => {
              if (this.revision === revision) {
                this.streaming = t;
                this.changed();
              }
            }));
        if (!tokens || estimated) this.estimated = true;
        this.tokens += tokens || Math.ceil((user.length + text.length) / 3);
        if (this.revision !== revision) return;
        if (asking) {
          if (toolMarkup(text)) throw Error(toolFailure());
          this.chat.push({ question, answer: text });
          return;
        }
        const analysis = parseAnalysis(
          text,
          new Set(eligible.map((s) => s.start_ms)),
          this.hidden,
          previous,
        );
        const snap: Snapshot = {
          ...analysis,
          version: 1,
          generatedAt: new Date().toISOString(),
          analyzedUntilMs: eligible.reduce(
            (max, s) => Math.max(max, s.end_ms),
            0,
          ),
          count: eligible.length,
          objective: this.plan.objective,
          minutes: this.plan.minutes,
          references: this.related.map(({ title, date }) => ({ title, date })),
          tokens: this.tokens,
          estimated: this.estimated,
          provider: name + ' · ' + model,
        };
        this.snapshot = snap;
        fresh.forEach((s) => this.covered.add(segmentKey(s)));
      } catch (e) {
        if (this.revision === revision) this.error = errorMessage(e);
      }
    })().finally(() => {
      this.chatController = undefined;
      this.elapsed = (Date.now() - this.startedAt) / 1000;
      this.streaming = '';
      this.busy = '';
      this.pending = undefined;
      this.changed();
    });
    return this.pending;
  }
}
