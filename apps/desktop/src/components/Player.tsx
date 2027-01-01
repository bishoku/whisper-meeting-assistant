import { errorMessage, msg } from '../i18n';
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Pause, Play } from 'lucide-react';
import { Meeting } from '../types';
import { formatMsToShortTime as time } from '../utils/exportTranscript';

const rate = 16000;
export type PlayerHandle = { seek: (ms: number) => void };
type Props = { meeting: Meeting; onPosition: (ms: number) => void };
export const Player = forwardRef<PlayerHandle, Props>(function Player(
  { meeting, onPosition },
  ref,
) {
  const channels = meeting.data.source === 'both' ? 2 : 1;
  const audio = useRef<AudioContext | null>(null);
  const [playing, setPlaying] = useState(false);
  const [position, show] = useState(0);
  const [duration, setDuration] = useState(
    (meeting.bytes - 44) / (32 * channels),
  );
  const [error, report] = useState('');
  const timer = useRef<number>();
  const update = useRef(onPosition);
  update.current = onPosition;
  function dispose() {
    window.clearInterval(timer.current);
    const ctx = audio.current;
    audio.current = null;
    if (ctx) void ctx.close();
  }
  useEffect(
    () => () => {
      dispose();
      update.current(-1);
    },
    [],
  );
  function pause() {
    dispose();
    setPlaying(false);
    update.current(-1);
  }
  async function play(ms: number) {
    dispose();
    report('');
    const start = Math.max(0, Math.floor(ms * 16));
    let ctx: AudioContext | undefined;
    try {
      ctx = new AudioContext();
      audio.current = ctx;
      setPlaying(true);
      await ctx.resume();
      if (audio.current !== ctx) return;
      let frame = start,
        total = Infinity,
        until = 0,
        origin = 0,
        loading = false;
      const engine = ctx;
      async function fill() {
        loading = true;
        const bytes = await invoke<ArrayBuffer>('audio_chunk', {
          id: meeting.id,
          frame,
        });
        if (audio.current !== engine) return;
        total = new DataView(bytes).getUint32(0, true);
        setDuration(total / 16);
        const samples = new Int16Array(bytes, 4);
        const count = samples.length / channels;
        const buffer = engine.createBuffer(channels, count, rate);
        for (let c = 0; c < channels; c++) {
          const dest = buffer.getChannelData(c);
          for (let i = 0; i < count; i++)
            dest[i] = samples[i * channels + c] / 32768;
        }
        const node = engine.createBufferSource();
        node.buffer = buffer;
        node.connect(engine.destination);
        const at = Math.max(until, engine.currentTime);
        if (frame === start || at > until) origin = at - frame / rate;
        node.start(at);
        until = at + count / rate;
        frame += count;
        loading = false;
      }
      await fill();
      if (audio.current !== engine) return;
      timer.current = window.setInterval(() => {
        const now = engine.currentTime;
        if (now >= until && frame >= total) {
          pause();
          show(0);
          return;
        }
        const ms = Math.max(0, (Math.min(now, until) - origin) * 1000);
        show(ms);
        update.current(ms);
        if (!loading && frame < total && until - now < 2)
          void fill().catch((e) => {
            if (engine === audio.current) {
              pause();
              report(errorMessage(e));
            }
          });
      }, 80);
    } catch (e) {
      if (ctx && audio.current !== ctx) return;
      pause();
      report(errorMessage(e));
    }
  }
  useImperativeHandle(ref, () => ({
    seek: (ms) => {
      show(ms);
      void play(ms);
    },
  }));
  return (
    <div className="player">
      <button
        className="primary"
        aria-label={playing ? msg('Duraklat') : msg('Sesi oynat')}
        onClick={() =>
          playing ? pause() : void play(position >= duration ? 0 : position)
        }
      >
        {playing ? <Pause /> : <Play />}
      </button>
      {error ? (
        <span role="alert">
          {msg('Ses oynatılamadı.')} {error}
        </span>
      ) : (
        <>
          <time>{time(position)}</time>
          <input
            aria-label={msg('Ses konumu')}
            type="range"
            min={0}
            max={duration}
            step={1}
            value={position}
            onChange={(e) => {
              const ms = Number(e.target.value);
              show(ms);
              if (playing) {
                if (ms >= duration) pause();
                else void play(ms);
              }
            }}
          />
          <time>{time(duration)}</time>
        </>
      )}
    </div>
  );
});
