import React from 'react';
import { CheckCircle2, Loader2, ShieldCheck } from 'lucide-react';
import type { LoadingStage } from '../types/brief';

interface LoadingStepperProps {
  stage: LoadingStage;
}

export const LoadingStepper: React.FC<LoadingStepperProps> = ({ stage }) => {
  const steps: Array<{ id: LoadingStage; label: string; detail: string }> = [
    {
      id: 'extracting',
      label: 'Extracting',
      detail: 'Identifying deliverables, dates, constraints & vague terms',
    },
    {
      id: 'verifying',
      label: 'Verifying',
      detail: 'Checking every quote against the exact source wording',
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
      <div className="flex items-center gap-2.5 mb-5">
        <ShieldCheck className="w-5 h-5" style={{ color: 'var(--accent-indigo)' }} aria-hidden />
        <h2 className="font-display text-2xl font-semibold" style={{ color: 'var(--ink-primary)' }}>
          Verifying client brief…
        </h2>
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
    </div>
  );
};
