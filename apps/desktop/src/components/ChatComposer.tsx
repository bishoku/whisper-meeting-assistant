import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Send, Square } from 'lucide-react';
import { tr } from '../services/memory';
import { msg } from '../i18n';

export function useChatScroll(
  enabled: boolean,
  scope: string,
  content: string,
  count: number,
) {
  const ref = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  useLayoutEffect(() => {
    setAway(false);
    if (ref.current)
      ref.current.scrollTop = enabled ? ref.current.scrollHeight : 0;
  }, [enabled, scope]);
  useLayoutEffect(() => {
    if (ref.current && enabled && !away)
      ref.current.scrollTop = ref.current.scrollHeight;
  }, [enabled, away, content, count]);
  return {
    feed: {
      ref,
      onScroll: () => {
        const box = ref.current;
        if (enabled && box && box.clientHeight)
          setAway(box.scrollHeight - box.clientHeight - box.scrollTop > 28);
      },
    },
    resume: enabled && away && (
      <button className="followAction" onClick={() => setAway(false)}>
        {tr('Son yanıta dön', 'Jump to latest')} ↓
      </button>
    ),
  };
}

type Props = {
  scope: string;
  input?: RefObject<HTMLTextAreaElement>;
  question: string;
  set: (value: string) => void;
  placeholder: string;
  limit?: number;
  disabled: boolean;
  blocked?: boolean;
  send: () => void;
  stop?: () => void;
};
export function ChatComposer({
  scope,
  input,
  question,
  set,
  placeholder,
  limit,
  disabled,
  blocked,
  send,
  stop,
}: Props) {
  const own = useRef<HTMLTextAreaElement>(null);
  const ref = input ?? own;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const resize = () => {
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 2 + 'px';
    };
    resize();
    let width = el.clientWidth;
    const observer = new ResizeObserver(() => {
      if (el.clientWidth !== width) {
        width = el.clientWidth;
        resize();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [question, ref]);
  const ready = !disabled && !blocked && !stop && !!question.trim();
  return (
    <div className="chatDock">
      <small title={scope}>{scope}</small>
      <form
        className="chatComposer"
        onSubmit={(e) => {
          e.preventDefault();
          if (ready) send();
        }}
      >
        <textarea
          rows={1}
          ref={ref}
          value={question}
          maxLength={limit}
          placeholder={placeholder}
          aria-label={placeholder}
          disabled={disabled}
          onChange={(e) => set(e.target.value)}
          onKeyDown={(e) => {
            if (
              e.key === 'Enter' &&
              !e.shiftKey &&
              !e.nativeEvent.isComposing
            ) {
              e.preventDefault();
              if (ready) send();
            }
          }}
        />
        {stop ? (
          <button
            type="button"
            onClick={stop}
            title={tr('Durdur', 'Stop')}
            aria-label={tr('Durdur', 'Stop')}
          >
            <Square size={15} fill="currentColor" />
          </button>
        ) : (
          <button
            type="submit"
            className="primary"
            disabled={!ready}
            aria-label={msg('Gönder')}
            title={tr(
              'Enter ile gönder · Shift+Enter ile yeni satır',
              'Enter to send · Shift+Enter for a new line',
            )}
          >
            <Send size={17} />
          </button>
        )}
      </form>
    </div>
  );
}
