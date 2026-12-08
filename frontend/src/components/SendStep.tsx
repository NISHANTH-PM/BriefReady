import React from 'react';
import { Check, Copy, Mail, MessageCircle, MessageSquare, Reply, Smartphone } from 'lucide-react';
import type { MessageTone } from '../types/brief';
import { buildEmailShareUrl, buildWhatsAppShareUrl } from '../utils/shareLinks';

interface SendStepProps {
  messageTone: MessageTone;
  draftedMessage: string;
  copiedKey: string | null;
  confirmedCount: number;
  unresolvedCount: number;
  usingBackendMessage: boolean;
  onChangeTone: (tone: MessageTone) => void;
  onCopyMessage: () => void;
  onOpenReplyMerger: () => void;
}

export const SendStep: React.FC<SendStepProps> = ({
  messageTone,
  draftedMessage,
  copiedKey,
  confirmedCount,
  unresolvedCount,
  usingBackendMessage,
  onChangeTone,
  onCopyMessage,
  onOpenReplyMerger,
}) => {
  const isCopied = copiedKey === 'send-step-msg';
  const toneLabel =
    messageTone === 'whatsapp' ? 'WhatsApp' : messageTone === 'sms' ? 'SMS' : 'Email';
  const hasShareableMessage = draftedMessage.trim().length > 0;

  const handleShareWhatsApp = () => {
    const url = buildWhatsAppShareUrl(draftedMessage);
    if (!url) return;
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleShareEmail = () => {
    const url = buildEmailShareUrl(draftedMessage);
    if (!url) return;
    window.location.href = url;
  };

  return (
    <div
      className="rounded-xl border p-4 sm:p-5 space-y-4"
      style={{
        backgroundColor: 'var(--bg-surface)',
        borderColor: 'var(--border-subtle)',
        boxShadow: 'var(--shadow-card)',
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="font-display text-lg font-semibold" style={{ color: 'var(--ink-primary)' }}>
            Ready-to-send client follow-up
          </h3>
          <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
            Recaps {confirmedCount} confirmed {confirmedCount === 1 ? 'fact' : 'facts'}
            {unresolvedCount > 0
              ? ` and asks ${unresolvedCount} open ${unresolvedCount === 1 ? 'question' : 'questions'}.`
              : ' — all details confirmed.'}
          </p>
        </div>

        {usingBackendMessage && (
          <span
            className="text-[11px] font-semibold px-2.5 py-1 rounded-full border"
            style={{
              backgroundColor: 'var(--status-confirmed-bg)',
              borderColor: 'var(--status-confirmed-border)',
              color: 'var(--status-confirmed-fg)',
            }}
          >
            Verified recap (Confirmed-only)
          </span>
        )}
      </div>

      {/* WhatsApp | SMS | Email Toggle */}
      <div
        role="group"
        aria-label="Choose message channel"
        className="inline-flex rounded-xl p-1 border"
        style={{
          backgroundColor: 'var(--bg-subtle)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <button
          type="button"
          onClick={() => onChangeTone('whatsapp')}
          aria-pressed={messageTone === 'whatsapp'}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg cursor-pointer transition-colors"
          style={{
            backgroundColor:
              messageTone === 'whatsapp' ? 'var(--accent-primary)' : 'transparent',
            color: messageTone === 'whatsapp' ? '#FFFFFF' : 'var(--ink-secondary)',
          }}
        >
          <MessageSquare className="w-3.5 h-3.5" aria-hidden />
          WhatsApp
        </button>

        <button
          type="button"
          onClick={() => onChangeTone('sms')}
          aria-pressed={messageTone === 'sms'}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg cursor-pointer transition-colors"
          style={{
            backgroundColor: messageTone === 'sms' ? 'var(--accent-primary)' : 'transparent',
            color: messageTone === 'sms' ? '#FFFFFF' : 'var(--ink-secondary)',
          }}
        >
          <Smartphone className="w-3.5 h-3.5" aria-hidden />
          SMS
        </button>

        <button
          type="button"
          onClick={() => onChangeTone('email')}
          aria-pressed={messageTone === 'email'}
          className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg cursor-pointer transition-colors"
          style={{
            backgroundColor: messageTone === 'email' ? 'var(--accent-primary)' : 'transparent',
            color: messageTone === 'email' ? '#FFFFFF' : 'var(--ink-secondary)',
          }}
        >
          <Mail className="w-3.5 h-3.5" aria-hidden />
          Email
        </button>
      </div>

      {/* Message Preview */}
      <div
        className="rounded-xl border p-4 whitespace-pre-wrap text-sm leading-relaxed"
        style={{
          backgroundColor: 'var(--bg-canvas)',
          borderColor: 'var(--border-subtle)',
          color: 'var(--ink-primary)',
        }}
      >
        {draftedMessage}
      </div>

      {/* Large Copy Button + share shortcuts + "Client replied?" link */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
        <button
          type="button"
          onClick={onCopyMessage}
          className="flex-1 inline-flex items-center justify-center gap-2 text-sm font-semibold px-5 py-3 rounded-xl text-white cursor-pointer transition-colors"
          style={{
            backgroundColor: isCopied ? 'var(--status-confirmed-fg)' : 'var(--accent-primary)',
          }}
        >
          {isCopied ? (
            <>
              <Check className="w-4 h-4" aria-hidden />
              <span>Copied {toneLabel} message!</span>
            </>
          ) : (
            <>
              <Copy className="w-4 h-4" aria-hidden />
              <span>Copy {toneLabel} message</span>
            </>
          )}
        </button>

        <div className="flex items-stretch gap-2">
          <button
            type="button"
            onClick={handleShareWhatsApp}
            disabled={!hasShareableMessage}
            aria-label="Share client message on WhatsApp"
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3.5 py-3 rounded-xl border cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            <MessageCircle
              className="w-4 h-4"
              style={{ color: 'var(--status-confirmed-fg)' }}
              aria-hidden
            />
            <span>WhatsApp</span>
          </button>

          <button
            type="button"
            onClick={handleShareEmail}
            disabled={!hasShareableMessage}
            aria-label="Share client message by email"
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-3.5 py-3 rounded-xl border cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            <Mail className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} aria-hidden />
            <span>Email</span>
          </button>
        </div>

        <button
          type="button"
          onClick={onOpenReplyMerger}
          className="inline-flex items-center justify-center gap-1.5 text-xs font-semibold px-4 py-3 rounded-xl border cursor-pointer transition-colors"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-strong)',
            color: 'var(--ink-primary)',
          }}
        >
          <Reply className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} aria-hidden />
          <span>Client replied? Merge answer</span>
        </button>
      </div>
    </div>
  );
};
