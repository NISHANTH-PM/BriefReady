import React, { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, RotateCw, ShieldAlert } from 'lucide-react';
import type { VerificationSummary } from '../types/brief';

interface TrustBarProps {
  verification: VerificationSummary;
  onFocusItem: (itemId: string) => void;
  onReplayCatch: () => void;
}

export const TrustBar: React.FC<TrustBarProps> = ({
  verification,
  onFocusItem,
  onReplayCatch,
}) => {
  const [expanded, setExpanded] = useState(false);
  const { totalQuotesChecked, verifiedQuotesCount, hallucinationsCaught, caughtItems } =
    verification;

  return (
    <section
      aria-label="Quote verification trust bar"
      className="rounded-xl border overflow-hidden shrink-0"
      style={{
        backgroundColor: 'var(--bg-evidence)',
        borderColor: 'var(--bg-evidence-elevated)',
        color: 'var(--ink-on-evidence)',
      }}
    >
      <div className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        {/* Left: Verified Stamp + Hero Trust Metric */}
        <div className="flex items-center gap-2.5 flex-wrap">
          <span
            className="inline-flex items-center justify-center w-7 h-7 rounded-full border shrink-0"
            style={{
              backgroundColor: 'rgba(52, 211, 153, 0.14)',
              borderColor: 'rgba(52, 211, 153, 0.4)',
              color: '#34D399',
            }}
          >
            <CheckCircle2 className="w-4 h-4" aria-hidden />
          </span>

          <p className="text-xs sm:text-sm font-semibold tracking-tight">
            <span>
              ✓ {verifiedQuotesCount}/{totalQuotesChecked} quotes verified in source text
            </span>
            <span className="mx-2 opacity-50" aria-hidden>
              ·
            </span>
            <span
              className={hallucinationsCaught > 0 ? 'animate-stamp inline-block' : ''}
              style={{
                color: hallucinationsCaught > 0 ? '#FDA4AF' : '#34D399',
              }}
            >
              {hallucinationsCaught}{' '}
              {hallucinationsCaught === 1 ? 'hallucination' : 'hallucinations'} caught
            </span>
          </p>
        </div>

        {/* Right: Replay Catch + Expand Audit Log */}
        {hallucinationsCaught > 0 && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onReplayCatch}
              className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-lg border cursor-pointer transition-colors"
              style={{
                backgroundColor: 'var(--bg-evidence-elevated)',
                borderColor: 'rgba(255,255,255,0.16)',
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
                backgroundColor: 'rgba(190, 18, 60, 0.28)',
                borderColor: 'rgba(253, 164, 175, 0.45)',
                color: '#FFE4E6',
              }}
            >
              <ShieldAlert className="w-3 h-3" aria-hidden />
              <span>Catch log</span>
              {expanded ? (
                <ChevronUp className="w-3 h-3" aria-hidden />
              ) : (
                <ChevronDown className="w-3 h-3" aria-hidden />
              )}
            </button>
          </div>
        )}
      </div>

      {hallucinationsCaught > 0 && expanded && (
        <div
          className="px-4 py-2.5 border-t space-y-1.5"
          style={{
            backgroundColor: 'var(--bg-evidence-elevated)',
            borderColor: 'rgba(255,255,255,0.1)',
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
                  style={{ backgroundColor: '#BE123C', color: '#FFFFFF' }}
                >
                  Demoted → Missing
                </span>
                <span style={{ color: 'var(--ink-on-evidence-muted)' }}>
                  Claimed quote{' '}
                  <span className="line-through" style={{ color: '#FDA4AF' }}>
                    “{c.rejectedQuote}”
                  </span>{' '}
                  not found in source text
                </span>
              </div>
              <button
                type="button"
                onClick={() => onFocusItem(c.id)}
                className="text-xs font-semibold underline underline-offset-2 cursor-pointer"
                style={{ color: '#93C5FD' }}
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
