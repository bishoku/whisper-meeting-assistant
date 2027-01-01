import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Ellipsis } from 'lucide-react';
import { tr } from '../services/memory';

export function MeetingMenu({ children }: { children: ReactNode }) {
  const [open, set] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const label = tr('Diğer işlemler', 'More actions');
  useEffect(() => {
    if (!open) return;
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) set(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <div
      ref={root}
      className="meetingMenu"
      onBlur={(e) => {
        if (
          e.relatedTarget &&
          !e.currentTarget.contains(e.relatedTarget as Node)
        )
          set(false);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          set(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        title={label}
        aria-label={label}
        aria-expanded={open}
        onClick={() => set(!open)}
      >
        <Ellipsis />
      </button>
      {open && (
        <div
          role="group"
          aria-label={label}
          onClick={(e) => {
            if ((e.target as Element).closest('button')) {
              set(false);
              button.current?.focus();
            }
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}
