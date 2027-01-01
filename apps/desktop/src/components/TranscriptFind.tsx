import { useEffect, useRef, useState, useMemo } from 'react';
import { ChevronUp, ChevronDown, X } from 'lucide-react';
import { speaker, speakers } from '../services/meetingStorage';
import { tr } from '../services/memory';
import { msg } from '../i18n';
import type { Meeting } from '../types';

export function TranscriptFind({
  meeting,
  jump,
  close,
}: {
  meeting: Meeting;
  jump: (index: number) => void;
  close: () => void;
}) {
  const [text, setText] = useState('');
  const [person, select] = useState('');
  const [cursor, move] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const segments = meeting.data.segments;
  const language = meeting.data.language || 'tr';
  const matches = useMemo(() => {
    const q = text.trim().toLocaleLowerCase(language);
    if (!q && !person) return [];
    return segments.flatMap((line, i) =>
      (!person || line.speaker_id === person) &&
      line.text.toLocaleLowerCase(language).includes(q)
        ? [i]
        : [],
    );
  }, [segments, language, text, person]);
  const count = matches.length;
  const current = count ? cursor % count : 0;
  function step(delta: number) {
    if (count) move((current + delta + count) % count);
  }
  useEffect(() => {
    input.current?.focus();
  }, []);
  // Incoming transcript lines must not pull readers back to an old hit.
  const match = matches[current];
  useEffect(() => {
    if (match !== undefined) jump(match);
  }, [match, text, person, jump]);
  return (
    <div
      className="findBar"
      role="search"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
        if (
          e.key === 'Enter' &&
          e.target === input.current &&
          !e.nativeEvent.isComposing
        ) {
          e.preventDefault();
          step(e.shiftKey ? -1 : 1);
        }
      }}
    >
      <input
        type="search"
        ref={input}
        id="findTranscript"
        value={text}
        placeholder={tr('Transkriptte ara', 'Find in transcript')}
        aria-label={tr('Transkriptte ara', 'Find in transcript')}
        onChange={(e) => {
          setText(e.target.value);
          move(0);
        }}
      />
      <select
        value={person}
        aria-label={msg('Konuşmacılar')}
        onChange={(e) => {
          select(e.target.value);
          move(0);
        }}
      >
        <option value="">{tr('Herkes', 'Everyone')}</option>
        {speakers(meeting).map((id) => (
          <option key={id} value={id}>
            {speaker(meeting, id)}
          </option>
        ))}
      </select>
      <small role="status">
        {count ? current + 1 + '/' + count : text.trim() || person ? '0' : '—'}
      </small>
      <button
        disabled={!count}
        onClick={() => step(-1)}
        aria-label={tr('Önceki eşleşme', 'Previous match')}
      >
        <ChevronUp />
      </button>
      <button
        disabled={!count}
        onClick={() => step(1)}
        aria-label={tr('Sonraki eşleşme', 'Next match')}
      >
        <ChevronDown />
      </button>
      <button onClick={close} aria-label={tr('Aramayı kapat', 'Close search')}>
        <X />
      </button>
    </div>
  );
}
