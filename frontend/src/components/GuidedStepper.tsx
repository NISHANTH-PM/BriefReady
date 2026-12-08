import React from 'react';
import { Check, ChevronRight, Layers, SlidersHorizontal } from 'lucide-react';
import type { GuidedStep } from '../types/brief';

interface GuidedStepperProps {
  currentStep: GuidedStep;
  hasAnalyzed: boolean;
  unresolvedCount: number;
  advancedView: boolean;
  onSelectStep: (step: GuidedStep) => void;
  onToggleAdvancedView: () => void;
}

const STEPS: Array<{ id: GuidedStep; num: number; label: string }> = [
  { id: 'paste', num: 1, label: 'Paste' },
  { id: 'review', num: 2, label: 'Review' },
  { id: 'resolve', num: 3, label: 'Resolve' },
  { id: 'send', num: 4, label: 'Send' },
];

export const GuidedStepper: React.FC<GuidedStepperProps> = ({
  currentStep,
  hasAnalyzed,
  unresolvedCount,
  advancedView,
  onSelectStep,
  onToggleAdvancedView,
}) => {
  const currentIndex = STEPS.findIndex((s) => s.id === currentStep);

  return (
    <nav
      aria-label="Brief workflow steps"
      className="border-b shrink-0 z-20"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="max-w-[1440px] mx-auto px-3 sm:px-6 min-h-11 py-1.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 sm:gap-3">
        <ol className="flex items-center gap-1 sm:gap-2 min-w-0 max-w-full overflow-x-auto">
          {STEPS.map((step, idx) => {
            const isActive = !advancedView && currentStep === step.id;
            const isDisabled = !hasAnalyzed && step.id !== 'paste';
            const isDone =
              hasAnalyzed &&
              (idx < currentIndex || (step.id === 'resolve' && unresolvedCount === 0));

            return (
              <React.Fragment key={step.id}>
                <li className="shrink-0">
                  <button
                    type="button"
                    disabled={isDisabled}
                    onClick={() => onSelectStep(step.id)}
                    aria-current={isActive ? 'step' : undefined}
                    className={`inline-flex items-center gap-1 sm:gap-1.5 text-[11px] sm:text-xs font-semibold px-2 sm:px-2.5 py-1 rounded-full border transition-colors ${
                      isDisabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'
                    }`}
                    style={{
                      backgroundColor: isActive
                        ? 'var(--accent-primary)'
                        : isDone
                        ? 'var(--status-confirmed-bg)'
                        : 'var(--bg-subtle)',
                      borderColor: isActive
                        ? 'var(--accent-primary)'
                        : isDone
                        ? 'var(--status-confirmed-border)'
                        : 'var(--border-subtle)',
                      color: isActive
                        ? '#FFFFFF'
                        : isDone
                        ? 'var(--status-confirmed-fg)'
                        : 'var(--ink-primary)',
                    }}
                  >
                    <span
                      className="w-4 h-4 rounded-full text-[10px] font-bold inline-flex items-center justify-center shrink-0"
                      style={{
                        backgroundColor: isActive
                          ? 'rgba(255,255,255,0.22)'
                          : isDone
                          ? 'var(--status-confirmed-fg)'
                          : 'var(--border-strong)',
                        color: isActive || isDone ? '#FFFFFF' : 'var(--ink-primary)',
                      }}
                      aria-hidden
                    >
                      {isDone && !isActive ? <Check className="w-2.5 h-2.5" /> : step.num}
                    </span>
                    <span>{step.label}</span>
                    {step.id === 'resolve' && hasAnalyzed && unresolvedCount > 0 && (
                      <span
                        className="text-[10px] font-bold px-1.5 py-0 rounded-full"
                        style={{
                          backgroundColor: isActive
                            ? 'rgba(255,255,255,0.22)'
                            : 'var(--status-unclear-bg)',
                          color: isActive ? '#FFFFFF' : 'var(--status-unclear-fg)',
                        }}
                      >
                        {unresolvedCount}
                      </span>
                    )}
                  </button>
                </li>
                {idx < STEPS.length - 1 && (
                  <li aria-hidden className="shrink-0">
                    <ChevronRight
                      className="w-3.5 h-3.5"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                  </li>
                )}
              </React.Fragment>
            );
          })}
        </ol>

        {hasAnalyzed && (
          <button
            type="button"
            onClick={onToggleAdvancedView}
            aria-pressed={advancedView}
            className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-lg border shrink-0 cursor-pointer transition-colors"
            style={{
              backgroundColor: advancedView ? 'var(--accent-primary-soft)' : 'var(--bg-subtle)',
              borderColor: advancedView ? 'var(--accent-primary)' : 'var(--border-strong)',
              color: advancedView ? 'var(--accent-primary)' : 'var(--ink-secondary)',
            }}
          >
            {advancedView ? (
              <>
                <Layers className="w-3.5 h-3.5" aria-hidden />
                <span>Guided flow</span>
              </>
            ) : (
              <>
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden />
                <span>Advanced view</span>
              </>
            )}
          </button>
        )}
      </div>
    </nav>
  );
};
