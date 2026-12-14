import React from 'react';
import { CheckCircle2, Loader2, ShieldCheck, X } from 'lucide-react';
import type { LoadingStage } from '../types/brief';

interface LoadingStepperProps {
  stage: LoadingStage;
  elapsedSeconds?: number;
  onCancel?: () => void;
}

export const LoadingStepper: React.FC<LoadingStepperProps> = ({
  stage,
  elapsedSeconds = 0,
  onCancel,
}) => {
  const steps: Array<{ id: LoadingStage; label: string; detail: string }> = [
    {
      id: 'extracting',
      label: 'Sending & Extracting',
      detail: 'Sending request to verification backend & extracting claims with quotes',
    },
    {
      id: 'verifying',
      label: 'Verifying Quotes & Gaps',
      detail: 'Checking every quote verbatim against source text and flagging contradictions',
    },
    {
      id: 'done',
      label: 'Done',
      detail: 'Locking unverified fields to "To be confirmed"',
    },
  ];

  const activeIdx =
    stage === 'extracting' ? 0 : stage === 'verifying' ? 1 : stage === 'done' ? 2 : -1;

  return (
    <div
      role="status"
      aria-live="polite"
      className="h-full flex flex-col justify-center max-w-lg mx-auto p-6"
    >
      <div className="flex items-center justify-between gap-2.5 mb-4">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5" style={{ color: 'var(--accent-indigo)' }} aria-hidden />
          <h2 className="font-display text-2xl font-semibold" style={{ color: 'var(--ink-primary)' }}>
            Verifying client brief…
          </h2>
        </div>
        {elapsedSeconds > 0 && (
          <span
            className="text-xs font-mono font-semibold px-2 py-0.5 rounded-md border tabular-nums"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            {elapsedSeconds}s
          </span>
        )}
      </div>

      <ol className="space-y-3">
        {steps.map((step, idx) => {
          const isComplete = idx < activeIdx || stage === 'done';
          const isCurrent = idx === activeIdx && stage !== 'done';

          return (
            <li
              key={step.id}
              className="flex items-start gap-3 rounded-xl border px-4 py-3 transition-colors"
              style={{
                backgroundColor: isCurrent ? 'var(--accent-indigo-soft)' : 'var(--bg-canvas)',
                borderColor: isCurrent ? 'var(--accent-indigo)' : 'var(--border-subtle)',
              }}
            >
              <div className="mt-0.5 shrink-0">
                {isComplete ? (
                  <CheckCircle2
                    className="w-4 h-4"
                    style={{ color: 'var(--status-confirmed-fg)' }}
                    aria-hidden
                  />
                ) : isCurrent ? (
                  <Loader2
                    className="w-4 h-4 animate-spin"
                    style={{ color: 'var(--accent-indigo)' }}
                    aria-hidden
                  />
                ) : (
                  <span
                    className="block w-4 h-4 rounded-full border-2"
                    style={{ borderColor: 'var(--border-strong)' }}
                    aria-hidden
                  />
                )}
              </div>
              <div>
                <div
                  className="text-sm font-semibold"
                  style={{
                    color: isCurrent ? 'var(--accent-indigo)' : 'var(--ink-primary)',
                  }}
                >
                  {step.label}
                </div>
                <div className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                  {step.detail}
                </div>
              </div>
            </li>
          );
        })}
      </ol>

      {elapsedSeconds >= 4 && stage !== 'done' && (
        <p className="mt-4 text-xs leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
          Waiting on the verification model — cold starts or multi-step claim checks can take 10–40s.
        </p>
      )}

      {onCancel && stage !== 'done' && (
        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-secondary)',
            }}
          >
            <X className="w-3.5 h-3.5" aria-hidden />
            Cancel
          </button>
        </div>
      )}
    </div>
  );
};
