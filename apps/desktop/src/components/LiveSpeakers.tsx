import { tr } from '../services/memory';
import { msg, locale } from '../i18n';
import { useState, memo, useEffect, useMemo, useRef } from 'react';
import { listen } from '@tauri-apps/api/event';
import { AudioLines } from 'lucide-react';
import type {
  AudioChannel,
  Meeting,
  RecordingTranscriptSegment as Segment,
} from '../types';
import { speaker } from '../services/meetingStorage';
import { formatMsToShortTime as time } from '../utils/exportTranscript';
import './liveSpeakers.css';

export function initials(name: string) {
  const words = name.trim().split(/\s+/);
  const first = Array.from(words[0])[0] || '?';
  return (
    first + (words.length > 1 ? Array.from(words[words.length - 1])[0] : '')
  ).toLocaleUpperCase(locale());
}
export function speakerColor(id: string) {
  const n = /^speaker_(\d+)$/.exec(id);
  return n
    ? 'color' + (1 + (Number(n[1]) % 8))
    : id === 'Sen'
      ? 'color0'
      : 'neutralVoice';
}
function Avatar({ name, flash }: { name: string; flash?: string }) {
  return (
    <span className="voiceAvatar" aria-hidden="true">
      {name ? initials(name) : <AudioLines size={20} />}
      {flash && <i key={flash} className="commitRing" />}
    </span>
  );
}

// Keep level updates outside the transcript render loop, even on long calls.
function Meter({ channel }: { channel: AudioChannel }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current!;
    const host = node.closest<HTMLElement>('.voicePerson')!;
    const bars = Array.from(node.querySelectorAll('i'));
    const levels = bars.map(() => 0);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let dead = false,
      timer: number | undefined;
    const idle = () => {
      host.style.removeProperty('--intensity');
      levels.fill(0);
      for (const bar of bars) bar.style.removeProperty('transform');
    };
    const off = listen<[AudioChannel, number]>(
      'whisper-core-level',
      ({ payload: [source, value] }) => {
        if (dead || source !== channel) return;
        window.clearTimeout(timer);
        if (!value || document.hidden) {
          idle();
          return;
        }
        const level = value / 100;
        host.style.setProperty(
          '--intensity',
          String(reduced.matches ? 1 : Math.min(1, level * 2)),
        );
        if (!reduced.matches) {
          levels.shift();
          levels.push(level);
          bars.forEach((bar, i) => {
            bar.style.transform = 'scaleY(' + (0.14 + 0.86 * levels[i]) + ')';
          });
        }
        timer = window.setTimeout(idle, 350);
      },
    ).catch(() => undefined);
    return () => {
      dead = true;
      window.clearTimeout(timer);
      idle();
      void off.then((fn) => fn?.());
    };
  }, [channel]);
  return (
    <span ref={ref} className="voiceMeter" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export function LiveSpeakers({
  m,
  mic,
  edit,
  recent,
}: {
  m: Meeting;
  mic: string;
  edit: (id: string) => void;
  recent?: Segment;
}) {
  const [expanded, expand] = useState(false);
  const { source, segments } = m.data;
  const totals = useMemo(() => {
    const result = new Map<string, number>();
    if (source !== 'sck') result.set(mic, 0);
    for (const s of segments)
      result.set(
        s.speaker_id,
        (result.get(s.speaker_id) || 0) + Math.max(0, s.end_ms - s.start_ms),
      );
    return [...result];
  }, [segments, source, mic]);
  const compact = totals.length > 4;
  const last = recent?.speaker_id ?? segments[segments.length - 1]?.speaker_id;
  return (
    <>
      {compact && (
        <div className="speakerOverview">
          {last && (
            <button className={speakerColor(last)} onClick={() => edit(last)}>
              <Avatar name={speaker(m, last)} />
              <span>
                <small>{tr('Son konuşan', 'Last speaker')}</small>
                {speaker(m, last)}
              </span>
            </button>
          )}
          <button aria-expanded={expanded} onClick={() => expand(!expanded)}>
            {expanded
              ? tr('Gizle', 'Hide')
              : tr('Katılımcılar', 'Participants')}{' '}
            ({totals.length})
          </button>
        </div>
      )}
      <div
        className={
          'voiceStrip' +
          (compact ? (expanded ? ' allPeople' : ' compactPeople') : '')
        }
        aria-label={msg('Konuşmacılar')}
      >
        {totals.map(([id, ms]) => {
          const name = speaker(m, id);
          const isMic = id === mic && source !== 'sck';
          return (
            <button
              type="button"
              key={id}
              className={'voicePerson ' + speakerColor(id)}
              aria-label={name + msg(' · Düzenle')}
              title={name + ' · ' + time(ms) + msg(' · Düzenle')}
              onClick={() => edit(id)}
            >
              <Avatar
                name={name}
                flash={
                  recent?.speaker_id === id
                    ? recent.start_ms + '-' + recent.end_ms
                    : undefined
                }
              />
              <span className="voiceName">{name}</span>
              <span className="voiceMeta">
                {isMic && <Meter channel="Mic" />}
                {time(ms)}
              </span>
            </button>
          );
        })}
        {source !== 'mic' && (
          <div className="voicePerson neutralVoice systemVoice">
            <Avatar name="" />
            <span className="voiceName">{msg('Uzak ses')}</span>
            <span className="voiceMeta">
              <Meter channel="System" />
            </span>
          </div>
        )}
      </div>
    </>
  );
}

export const LiveLine = memo(function LiveLine({
  line,
  name,
  index,
  edit,
  match,
}: {
  line: Segment;
  name: string;
  index: number;
  edit: (id: string) => void;
  match: boolean;
}) {
  return (
    <div
      id={'line-' + index}
      className={
        'voiceLine ' + speakerColor(line.speaker_id) + (match ? ' match' : '')
      }
    >
      <Avatar name={name} />
      <div>
        <button onClick={() => edit(line.speaker_id)}>{name}</button>
        <time>{time(line.start_ms)}</time>
        <p>{line.text}</p>
      </div>
    </div>
  );
});

export function Incoming({
  micName,
  partial,
}: {
  micName: string;
  partial: Record<AudioChannel, string>;
}) {
  return (
    <>
      {(['Mic', 'System'] as const).map((channel) => {
        const own = channel === 'Mic';
        return partial[channel] ? (
          <div
            key={channel}
            className={
              'voiceLine incoming ' + (own ? 'color0' : 'neutralVoice')
            }
          >
            <Avatar name={own ? micName : ''} />
            <div>
              <strong>{own ? micName : msg('Toplantı sesi')}</strong>
              <span className="speakingDots" aria-hidden="true">
                <i />
                <i />
                <i />
              </span>
              <p>{partial[channel]}</p>
            </div>
          </div>
        ) : null;
      })}
    </>
  );
}
