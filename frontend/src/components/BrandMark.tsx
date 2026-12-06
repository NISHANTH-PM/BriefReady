import React from 'react';

interface BrandMarkProps {
  onDark?: boolean;
}

/**
 * Obsidian Notary wordmark & circular VERIFIED notary stamp emblem.
 */
export const BrandMark: React.FC<BrandMarkProps> = ({ onDark = false }) => {
  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      <svg
        width={30}
        height={30}
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
        className="shrink-0"
      >
        <circle
          cx="18"
          cy="18"
          r="15.5"
          stroke={onDark ? '#6382FF' : 'var(--accent-indigo)'}
          strokeWidth="1.75"
          fill={onDark ? 'rgba(99, 130, 255, 0.14)' : 'var(--accent-indigo-soft)'}
        />
        <circle
          cx="18"
          cy="18"
          r="11.5"
          stroke={onDark ? '#94A3B8' : 'var(--accent-indigo)'}
          strokeWidth="1"
          strokeDasharray="2.2 2.2"
        />
        <path
          d="M13 18.2L16.3 21.5L23.2 14.5"
          stroke={onDark ? '#FFFFFF' : 'var(--accent-indigo)'}
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      <div className="flex items-baseline gap-2">
        <span
          className="font-display text-2xl font-semibold tracking-tight"
          style={{ color: onDark ? '#FFFFFF' : 'var(--ink-primary)' }}
        >
          BriefReady
        </span>
        <span
          className="text-[11px] font-bold uppercase tracking-[0.14em] px-2 py-0.5 rounded border"
          style={{
            color: onDark ? '#C7D2FE' : 'var(--accent-indigo)',
            backgroundColor: onDark ? 'rgba(99, 130, 255, 0.16)' : 'var(--accent-indigo-soft)',
            borderColor: onDark ? 'rgba(199, 210, 254, 0.3)' : 'var(--accent-indigo-border)',
          }}
        >
          Verifier
        </span>
      </div>
    </div>
  );
};
