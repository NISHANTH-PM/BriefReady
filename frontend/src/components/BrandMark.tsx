import React from 'react';

interface BrandMarkProps {
  onDark?: boolean;
}

/**
 * Editorial wordmark & circular VERIFIED notary stamp emblem.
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
          stroke={onDark ? '#97CEB3' : 'var(--accent-primary)'}
          strokeWidth="1.75"
          fill={onDark ? 'rgba(151, 206, 179, 0.14)' : 'var(--accent-primary-soft)'}
        />
        <circle
          cx="18"
          cy="18"
          r="11.5"
          stroke={onDark ? '#C7D3CC' : 'var(--accent-primary)'}
          strokeWidth="1"
          strokeDasharray="2.2 2.2"
        />
        <path
          d="M13 18.2L16.3 21.5L23.2 14.5"
          stroke={onDark ? '#FAF7F2' : 'var(--accent-primary)'}
          strokeWidth="2.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>

      <div className="flex items-baseline gap-2">
        <span
          className="font-display text-2xl font-semibold tracking-tight"
          style={{ color: onDark ? '#FAF7F2' : 'var(--ink-primary)' }}
        >
          BriefReady
        </span>
        {/* <span
          className="text-[11px] font-bold uppercase tracking-[0.14em] px-2 py-0.5 rounded border"
          style={{
            color: onDark ? '#DDF0E5' : 'var(--accent-primary)',
            backgroundColor: onDark ? 'rgba(151, 206, 179, 0.16)' : 'var(--accent-primary-soft)',
            borderColor: onDark ? 'rgba(151, 206, 179, 0.35)' : 'var(--accent-primary-border)',
          }}
        >
          Verifier
        </span> */}
      </div>
    </div>
  );
};
