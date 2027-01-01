import { msg } from '../i18n';
import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent,
} from 'react';

const storageKey = 'assistant.panelWidth';
const minWidth = 340;
const transcriptMin = 400;
export function panelWidth(preferred: number, viewport: number) {
  const fallback = Math.min(410, Math.round(viewport * 0.34));
  const requested =
    Number.isFinite(preferred) && preferred > 0 ? preferred : fallback;
  return Math.max(
    minWidth,
    Math.min(Math.round(requested), viewport - transcriptMin),
  );
}

export function ResizablePanel({
  children,
  label = msg('Canlı Asistan'),
}: {
  children: ReactNode;
  label?: string;
}) {
  const [viewport, setViewport] = useState(() => window.innerWidth);
  const [preferred, setPreferred] = useState(() =>
    Number(localStorage.getItem(storageKey)),
  );
  const drag = useRef<{
    id: number;
    x: number;
    width: number;
    original: number;
  }>();
  const width = panelWidth(preferred, viewport);
  useEffect(() => {
    const resize = () => setViewport(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
  function save(value: number) {
    setPreferred(value);
    if (value) localStorage.setItem(storageKey, String(value));
    else localStorage.removeItem(storageKey);
  }
  function move(e: PointerEvent<HTMLDivElement>, commit = false) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    const next = panelWidth(
      Math.max(minWidth, start.width + start.x - e.clientX),
      viewport,
    );
    if (commit) {
      drag.current = undefined;
      save(next);
    } else setPreferred(next);
  }
  function cancel() {
    if (drag.current) {
      setPreferred(drag.current.original);
      drag.current = undefined;
    }
  }
  return (
    <div
      className="assistantPanel"
      role="complementary"
      aria-label={label}
      style={{ width }}
    >
      <div
        className="panelDivider"
        role="separator"
        tabIndex={0}
        aria-orientation="vertical"
        aria-label={label + msg(' genişliği')}
        aria-valuenow={width}
        aria-valuetext={width + msg(' piksel')}
        aria-valuemin={minWidth}
        aria-valuemax={Math.max(minWidth, viewport - transcriptMin)}
        title={msg(
          'Genişliği ayarlamak için sürükle. Varsayılana dönmek için çift tıkla.',
        )}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || drag.current) return;
          e.preventDefault();
          e.currentTarget.focus({ preventScroll: true });
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = {
            id: e.pointerId,
            x: e.clientX,
            width,
            original: preferred,
          };
        }}
        onPointerMove={(e) => move(e)}
        onPointerUp={(e) => move(e, true)}
        onPointerCancel={cancel}
        onLostPointerCapture={cancel}
        onDoubleClick={() => save(0)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 64 : 16;
          const next = (
            {
              ArrowLeft: width + step,
              ArrowRight: width - step,
              Home: minWidth,
              End: viewport - transcriptMin,
              Enter: 0,
            } as Record<string, number>
          )[e.key];
          if (typeof next !== 'number') return;
          e.preventDefault();
          save(next === 0 ? 0 : panelWidth(next, viewport));
        }}
      />
      {children}
    </div>
  );
}
