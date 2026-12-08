import React from 'react';
import { ArrowRight, CheckCircle2, Sparkles } from 'lucide-react';
import type { BriefGuidance, GuidedStep } from '../types/brief';

interface NextActionBarProps {
  guidance: BriefGuidance;
  readinessScore: number;
  unresolvedCount: number;
  currentStep: GuidedStep;
  onAction: (targetStep: GuidedStep) => void;
}

export const NextActionBar: React.FC<NextActionBarProps> = ({
  guidance,
  readinessScore,
  unresolvedCount,
  currentStep,
  onAction,
}) => {
  const clampedReadiness = Math.max(0, Math.min(100, Math.round(readinessScore)));
  const isReady = guidance.ready_to_send && guidance.must_ask_remaining === 0 && unresolvedCount === 0;

  const readinessText = isReady
    ? 'Your brief is ready'
    : `${clampedReadiness}% ready, resolve ${Math.max(1, guidance.must_ask_remaining || unresolvedCount)} more to send`;

  const targetStep: GuidedStep =
    isReady || guidance.stage_hint === 'send'
      ? 'send'
      : currentStep === 'resolve' && unresolvedCount === 0
      ? 'send'
      : 'resolve';

  const ctaLabel =
    targetStep === 'send'
      ? 'Go to Send'
      : currentStep === 'resolve'
      ? 'Resolve next'
      : 'Resolve issues';

  return (
    <div
      role="region"
      aria-label="Next best action and readiness"
      className="relative z-10 rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0"
      style={{
        backgroundColor: isReady ? 'var(--status-confirmed-bg)' : 'var(--accent-primary-soft)',
        borderColor: isReady ? 'var(--status-confirmed-border)' : 'var(--accent-primary-border)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="inline-flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider"
            style={{
              color: isReady ? 'var(--status-confirmed-fg)' : 'var(--accent-primary)',
            }}
          >
            {isReady ? (
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />
            ) : (
              <Sparkles className="w-3.5 h-3.5" aria-hidden />
            )}
            Next best action
          </span>
          <span
            className="text-xs font-bold px-2 py-0.5 rounded-full border"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: isReady
                ? 'var(--status-confirmed-border)'
                : 'var(--accent-primary-border)',
              color: isReady ? 'var(--status-confirmed-fg)' : 'var(--ink-primary)',
            }}
          >
            {readinessText}
          </span>
        </div>

        <p className="text-xs sm:text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
          {guidance.next_action}
        </p>

        {/* Visual readiness progress bar */}
        <div
          className="w-full max-w-xs h-1.5 rounded-full overflow-hidden"
          style={{ backgroundColor: 'var(--bg-surface)' }}
          role="progressbar"
          aria-valuenow={clampedReadiness}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Brief readiness"
        >
          <div
            className="h-full rounded-full transition-all duration-300"
            style={{
              width: `${clampedReadiness}%`,
              backgroundColor: isReady
                ? 'var(--status-confirmed-fg)'
                : clampedReadiness >= 50
                ? 'var(--accent-primary)'
                : 'var(--status-unclear-fg)',
            }}
          />
        </div>
      </div>

      {currentStep !== targetStep && (
        <button
          type="button"
          onClick={() => onAction(targetStep)}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-2 rounded-lg text-white cursor-pointer transition-colors shrink-0"
          style={{
            backgroundColor: isReady ? 'var(--status-confirmed-fg)' : 'var(--accent-primary)',
          }}
        >
          <span>{ctaLabel}</span>
          <ArrowRight className="w-3.5 h-3.5" aria-hidden />
        </button>
      )}
    </div>
  );
};
