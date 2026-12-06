import React from 'react';
import { AlertTriangle, CheckCircle2, Lock } from 'lucide-react';
import type { BriefStatus } from '../types/brief';

interface StatusBadgeProps {
  status: BriefStatus;
  size?: 'sm' | 'md';
}

const STATUS_CONFIG: Record<
  BriefStatus,
  {
    label: string;
    icon: React.FC<{ className?: string; 'aria-hidden'?: boolean }>;
    fg: string;
    bg: string;
    border: string;
  }
> = {
  confirmed: {
    label: 'Confirmed',
    icon: CheckCircle2,
    fg: 'var(--status-confirmed-fg)',
    bg: 'var(--status-confirmed-bg)',
    border: 'var(--status-confirmed-border)',
  },
  unclear: {
    label: 'Unclear',
    icon: AlertTriangle,
    fg: 'var(--status-unclear-fg)',
    bg: 'var(--status-unclear-bg)',
    border: 'var(--status-unclear-border)',
  },
  missing: {
    label: 'Missing',
    icon: Lock,
    fg: 'var(--status-missing-fg)',
    bg: 'var(--status-missing-bg)',
    border: 'var(--status-missing-border)',
  },
};

export const StatusBadge: React.FC<StatusBadgeProps> = ({ status, size = 'sm' }) => {
  const cfg = STATUS_CONFIG[status];
  const Icon = cfg.icon;

  return (
    <span
      className={`inline-flex items-center gap-1.5 font-semibold rounded-full border select-none ${
        size === 'sm' ? 'text-xs px-2.5 py-0.5' : 'text-[13px] px-3 py-1'
      }`}
      style={{
        color: cfg.fg,
        backgroundColor: cfg.bg,
        borderColor: cfg.border,
      }}
    >
      <Icon className={size === 'sm' ? 'w-3.5 h-3.5' : 'w-4 h-4'} aria-hidden />
      <span>{cfg.label}</span>
    </span>
  );
};
