import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, RotateCw, ShieldAlert } from 'lucide-react';
import type { BriefMetrics, ExtractorMode, VerificationSummary } from '../types/brief';

interface TrustBarProps {
  verification: VerificationSummary;
  metrics: BriefMetrics;
  extractorMode: ExtractorMode;
  /**
   * Number of accepted reply changes that are not reflected in the backend metrics. When
   * positive, the gauges are labelled as the original analysis rather than current state.
   */
  staleAcceptedCount?: number;
  onFocusItem: (itemId: string) => void;
  onReplayCatch: () => void;
}

interface CircularGaugeProps {
  label: string;
  value: number;
  sublabel: string;
  tone: 'sage' | 'amber' | 'rose';
}

const CircularGauge: React.FC<CircularGaugeProps> = ({ label, value, sublabel, tone }) => {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  const radius = 19;
  const circumference = 2 * Math.PI * radius;
  const dashOffset = circumference - (clamped / 100) * circumference;

  const strokeColor =
    tone === 'sage'
      ? '#5ED09E'
      : tone === 'amber'
      ? '#F0B654'
      : '#F08090';

  return (
    <div
      className="flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg border shrink-0"
      style={{
        backgroundColor: 'var(--bg-evidence-elevated)',
        borderColor: 'rgba(255, 255, 255, 0.14)',
      }}
      aria-label={`${label}: ${clamped}% (${sublabel})`}
    >
      <div className="relative w-11 h-11 flex items-center justify-center shrink-0">
        <svg className="w-11 h-11 -rotate-90" viewBox="0 0 48 48" aria-hidden="true">
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke="rgba(255,255,255,0.16)"
            strokeWidth="4"
          />
          <circle
            cx="24"
            cy="24"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="4"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
          />
        </svg>
        <span
          className="absolute text-[11px] font-bold tabular-nums"
          style={{ color: 'var(--ink-on-evidence)' }}
        >
          {clamped}%
        </span>
      </div>

      <div className="leading-tight">
        <div
          className="text-[11px] font-bold uppercase tracking-wider"
          style={{ color: 'var(--ink-on-evidence)' }}
        >
          {label}
        </div>
        <div
          className="text-[11px]"
          style={{ color: 'var(--ink-on-evidence-muted)' }}
        >
          {sublabel}
        </div>
      </div>
    </div>
  );
};

export const TrustBar: React.FC<TrustBarProps> = ({
  verification,
  metrics,
  staleAcceptedCount = 0,
  onFocusItem,
  onReplayCatch,
}) => {
  const [expanded, setExpanded] = useState(false);
  const { totalQuotesChecked, verifiedQuotesCount, hallucinationsCaught, caughtItems } =
    verification;

  const confidenceTone: 'sage' | 'amber' | 'rose' =
    metrics.confidenceScore >= 90 ? 'sage' : metrics.confidenceScore >= 70 ? 'amber' : 'rose';
  const readinessTone: 'sage' | 'amber' | 'rose' =
    metrics.readinessScore >= 75 ? 'sage' : metrics.readinessScore >= 40 ? 'amber' : 'rose';

  // The data source must never be ambiguous: API results and offline/demo results look the same.
  // const modeLabel =
  //   extractorMode === 'backend-api'
  //     ? 'FastAPI Verified'
  //     : extractorMode === 'mock-sample'
  //     ? 'Demo Sample Data'
  //     : 'Offline Heuristic';
  // const modeTitle =
  //   extractorMode === 'backend-api'
  //     ? 'Verified by the BriefReady API (/api/analyze).'
  //     : extractorMode === 'mock-sample'
  //     ? 'Built-in demo sample, verified locally with the deterministic verifier.'
  //     : 'Local heuristic extractor, verified locally. The BriefReady API was not used.';

  return (
    <section
      aria-label="Quote verification proof bar and metrics"
      className="rounded-xl border overflow-hidden shrink-0"
      style={{
        backgroundColor: 'var(--bg-evidence)',
        borderColor: 'var(--bg-evidence-elevated)',
        color: 'var(--ink-on-evidence)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <div className="px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        {/* Left: Proof summary + Catch controls */}
        <div className="space-y-2 min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              className="inline-flex items-center justify-center w-6 h-6 rounded-full border shrink-0"
              style={{
                backgroundColor: 'rgba(94, 208, 158, 0.16)',
                borderColor: 'rgba(94, 208, 158, 0.45)',
                color: '#5ED09E',
              }}
            >
              <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />
            </span>

            <p className="text-xs sm:text-sm font-semibold tracking-tight">
              <span>
                {verifiedQuotesCount}/{totalQuotesChecked} quotes verified
              </span>
              <span className="mx-2 opacity-50" aria-hidden>
                ·
              </span>
              <span
                className={hallucinationsCaught > 0 ? 'animate-stamp inline-block' : ''}
                style={{
                  color: hallucinationsCaught > 0 ? '#F08090' : '#5ED09E',
                }}
              >
                {hallucinationsCaught}{' '}
                {hallucinationsCaught === 1 ? 'hallucination' : 'hallucinations'} caught
              </span>
            </p>

            {/* <span
              title={modeTitle}
              className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider px-2 py-0.5 rounded-full border"
              style={{
                backgroundColor: 'var(--bg-evidence-elevated)',
                borderColor: 'rgba(255,255,255,0.16)',
                color: 'var(--ink-on-evidence-muted)',
              }}
            >
              <ShieldCheck className="w-3 h-3" aria-hidden />
              {modeLabel}
            </span> */}
          </div>

          {hallucinationsCaught > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onReplayCatch}
                className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer transition-colors"
                style={{
                  backgroundColor: 'var(--bg-evidence-elevated)',
                  borderColor: 'rgba(255,255,255,0.18)',
                  color: 'var(--ink-on-evidence-muted)',
                }}
                title="Replay the deterministic hallucination-catch animation"
              >
                <RotateCw className="w-3 h-3" aria-hidden />
                Replay catch
              </button>

              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                aria-expanded={expanded}
                className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer"
                style={{
                  backgroundColor: 'rgba(168, 40, 59, 0.35)',
                  borderColor: 'rgba(240, 128, 144, 0.5)',
                  color: '#FAF7F2',
                }}
              >
                <ShieldAlert className="w-3 h-3" aria-hidden />
                <span>Catch log ({hallucinationsCaught})</span>
                {expanded ? (
                  <ChevronUp className="w-3 h-3" aria-hidden />
                ) : (
                  <ChevronDown className="w-3 h-3" aria-hidden />
                )}
              </button>
            </div>
          )}
        </div>

        {/* Right: Circular Confidence & Readiness Gauges */}
        <div className="flex items-center gap-2.5 shrink-0">
          <CircularGauge
            label="Confidence"
            value={metrics.confidenceScore}
            sublabel={`${metrics.verifiedQuotes}/${metrics.totalProposedQuotes} quotes`}
            tone={confidenceTone}
          />
          <CircularGauge
            label="Readiness"
            value={metrics.readinessScore}
            sublabel={`${metrics.confirmedItems}/${metrics.totalItems} confirmed`}
            tone={readinessTone}
          />
        </div>
      </div>

      {staleAcceptedCount > 0 && (
        <div
          className="px-4 py-2 border-t text-[11px] leading-relaxed"
          style={{
            backgroundColor: 'var(--bg-evidence-elevated)',
            borderColor: 'rgba(255,255,255,0.12)',
            color: 'var(--ink-on-evidence-muted)',
          }}
        >
          <strong style={{ color: '#F0B654' }}>Original analysis metrics.</strong>{' '}
          {staleAcceptedCount} accepted reply{' '}
          {staleAcceptedCount === 1 ? 'change is' : 'changes are'} not reflected in these
          numbers. Re-analyse to recalculate confidence and readiness.
        </div>
      )}

      {hallucinationsCaught > 0 && expanded && (
        <div
          className="px-4 py-2.5 border-t space-y-1.5"
          style={{
            backgroundColor: 'var(--bg-evidence-elevated)',
            borderColor: 'rgba(255,255,255,0.12)',
          }}
        >
          {caughtItems.map((c) => (
            <div
              key={c.id}
              className="flex flex-wrap items-center justify-between gap-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded"
                  style={{ backgroundColor: '#A8283B', color: '#FAF7F2' }}
                >
                  Rejected → Missing
                </span>
                <span style={{ color: 'var(--ink-on-evidence-muted)' }}>
                  Claimed quote{' '}
                  <span className="line-through" style={{ color: '#F08090' }}>
                    “{c.rejectedQuote}”
                  </span>{' '}
                  not found in source text
                  {c.errorCodes && c.errorCodes.length > 0 ? ` (${c.errorCodes.join(', ')})` : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onFocusItem(c.id)}
                className="text-xs font-semibold underline underline-offset-2 cursor-pointer"
                style={{ color: '#97CEB3' }}
              >
                Jump to row
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
