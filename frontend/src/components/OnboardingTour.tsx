import React, { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, Copy, Highlighter, Palette, X } from 'lucide-react';

interface OnboardingTourProps {
  isOpen: boolean;
  onDismiss: () => void;
}

const TOUR_STEPS = [
  {
    id: 'colors',
    title: '1. Honest color-coded statuses',
    description:
      'Green (Confirmed) means backed by an exact client quote. Amber (Unclear) flags vague words like "modern" or "soon". Red (Missing) marks decisions to confirm with the client.',
    icon: Palette,
    badge: 'Colors',
  },
  {
    id: 'quotes',
    title: '2. Click any quote to jump & verify',
    description:
      'Every Confirmed or Unclear row links directly to the client’s exact words on the left. Dotted underlines highlight any summary word not in the client’s message.',
    icon: Highlighter,
    badge: 'Quote highlights',
  },
  {
    id: 'copy',
    title: '3. Copy a client-ready follow-up',
    description:
      'Use the sticky copy bar (or Step 4: Send) to copy a WhatsApp, SMS, or Email message that recaps only Confirmed facts and asks the right follow-up questions.',
    icon: Copy,
    badge: 'Copy button',
  },
];

export const OnboardingTour: React.FC<OnboardingTourProps> = ({ isOpen, onDismiss }) => {
  const [stepIdx, setStepIdx] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    setStepIdx(0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDismiss();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onDismiss]);

  if (!isOpen) return null;

  const step = TOUR_STEPS[stepIdx];
  const Icon = step.icon;
  const isLast = stepIdx === TOUR_STEPS.length - 1;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="tour-title"
      className="fixed bottom-16 left-4 right-4 sm:left-auto sm:right-6 sm:w-96 z-50 rounded-2xl border p-4 space-y-3"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--accent-primary)',
        boxShadow: 'var(--shadow-elevated)',
      }}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2">
          <span
            className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0"
            style={{
              backgroundColor: 'var(--accent-primary-soft)',
              color: 'var(--accent-primary)',
            }}
          >
            <Icon className="w-4 h-4" aria-hidden />
          </span>
          <div>
            <span
              className="text-[10px] font-bold uppercase tracking-wider block"
              style={{ color: 'var(--accent-primary)' }}
            >
              Quick Tour · {step.badge} ({stepIdx + 1}/3)
            </span>
            <h3 id="tour-title" className="text-sm font-bold" style={{ color: 'var(--ink-primary)' }}>
              {step.title}
            </h3>
          </div>
        </div>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Close tour"
          className="p-1 rounded-lg cursor-pointer"
          style={{ color: 'var(--ink-muted)' }}
        >
          <X className="w-4 h-4" aria-hidden />
        </button>
      </div>

      <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
        {step.description}
      </p>

      <div className="flex items-center justify-between pt-1">
        <div className="flex items-center gap-1.5" aria-hidden>
          {TOUR_STEPS.map((s, idx) => (
            <span
              key={s.id}
              className="h-1.5 rounded-full transition-all"
              style={{
                width: idx === stepIdx ? '18px' : '6px',
                backgroundColor:
                  idx === stepIdx ? 'var(--accent-primary)' : 'var(--border-strong)',
              }}
            />
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onDismiss}
            className="text-xs font-medium px-2.5 py-1.5 rounded-lg cursor-pointer"
            style={{ color: 'var(--ink-muted)' }}
          >
            Skip
          </button>
          <button
            type="button"
            onClick={() => (isLast ? onDismiss() : setStepIdx((i) => i + 1))}
            className="inline-flex items-center gap-1 text-xs font-semibold px-3 py-1.5 rounded-lg text-white cursor-pointer"
            style={{ backgroundColor: 'var(--accent-primary)' }}
          >
            {isLast ? (
              <>
                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />
                <span>Got it</span>
              </>
            ) : (
              <>
                <span>Next</span>
                <ArrowRight className="w-3.5 h-3.5" aria-hidden />
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
