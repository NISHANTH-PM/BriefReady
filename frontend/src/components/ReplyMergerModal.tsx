import React, { useEffect, useState } from 'react';
import { ArrowRight, Check, Quote, Reply, ShieldCheck, X } from 'lucide-react';
import { mergeClientReply } from '../api/briefApi';
import { findProposalQuestion, hasValidQuestionProvenance } from '../engine/temporal';
import type { BriefItem, BriefQuestion, ReplyUpdateProposal } from '../types/brief';

interface ReplyMergerModalProps {
  isOpen: boolean;
  items: BriefItem[];
  questions: BriefQuestion[];
  onClose: () => void;
  onAcceptProposal: (proposal: ReplyUpdateProposal) => void;
}

const SAMPLE_REPLY =
  'Figma files arrive October 10. Pages should load under 1.8 seconds. Maya Lin approves the final site, and Recharge fees are separate from the $4,500 budget.';

export const ReplyMergerModal: React.FC<ReplyMergerModalProps> = ({
  isOpen,
  items,
  questions,
  onClose,
  onAcceptProposal,
}) => {
  const [replyText, setReplyText] = useState('');
  const [isChecking, setIsChecking] = useState(false);
  const [proposals, setProposals] = useState<ReplyUpdateProposal[] | null>(null);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [acceptedIds, setAcceptedIds] = useState<Set<string>>(new Set());
  const [rejectedCount, setRejectedCount] = useState(0);
  const [mode, setMode] = useState<'backend-api' | 'offline-verifier' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleVerifyReply = async () => {
    setError(null);
    if (!replyText.trim()) {
      setError('Paste a client reply message before verifying.');
      return;
    }
    setIsChecking(true);
    try {
      const result = await mergeClientReply(items, questions, replyText);
      setProposals(result.proposed_updates);
      setRejectedCount(result.rejected_count);
      setMode(result.mode);
      setDismissedIds(new Set());
      setAcceptedIds(new Set());
    } catch {
      setError('Could not verify reply sentences. Please try again.');
    } finally {
      setIsChecking(false);
    }
  };

  const handleAccept = (proposal: ReplyUpdateProposal) => {
    if (!hasValidQuestionProvenance(proposal, questions)) {
      setError(
        proposal.source_question_id
          ? 'This proposal does not match its source question and was not applied.'
          : 'This proposal has no verified source question and needs manual review.'
      );
      return;
    }
    onAcceptProposal(proposal);
    setAcceptedIds((prev) => new Set(prev).add(proposal.item_id));
  };

  const handleDismiss = (itemId: string) => {
    setDismissedIds((prev) => new Set(prev).add(itemId));
  };

  const visibleProposals = (proposals ?? []).filter(
    (p) => !dismissedIds.has(p.item_id)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(20, 28, 24, 0.55)' }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reply-merger-title"
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-elevated)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2">
            <Reply className="w-4 h-4" style={{ color: 'var(--accent-primary)' }} aria-hidden />
            <h2
              id="reply-merger-title"
              className="text-sm sm:text-base font-semibold"
              style={{ color: 'var(--ink-primary)' }}
            >
              Verify &amp; Merge Client Reply
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close reply merger modal"
            className="p-1.5 rounded-lg border cursor-pointer"
            style={{
              backgroundColor: 'var(--bg-surface)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-secondary)',
            }}
          >
            <X className="w-4 h-4" aria-hidden />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              Each update is verified against an exact reply sentence and stays pending until you click{' '}
              <strong>Accept</strong>.
            </p>
            <button
              type="button"
              onClick={() => {
                setReplyText(SAMPLE_REPLY);
                setError(null);
              }}
              className="text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer"
              style={{
                backgroundColor: 'var(--accent-primary-soft)',
                borderColor: 'var(--accent-primary-border)',
                color: 'var(--accent-primary)',
              }}
            >
              Fill sample reply
            </button>
          </div>

          <div>
            <label htmlFor="client-reply-textarea" className="sr-only">
              Paste client follow-up reply
            </label>
            <textarea
              id="client-reply-textarea"
              rows={4}
              value={replyText}
              onChange={(e) => {
                setReplyText(e.target.value);
                if (error) setError(null);
              }}
              placeholder="Paste the client's reply email or chat message here..."
              className="w-full rounded-xl border p-3 text-sm leading-relaxed"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: error ? 'var(--status-missing-border)' : 'var(--border-strong)',
                color: 'var(--ink-primary)',
              }}
            />
          </div>

          {error && (
            <p
              role="alert"
              className="text-xs font-semibold px-3 py-2 rounded-lg border"
              style={{
                color: 'var(--status-missing-fg)',
                backgroundColor: 'var(--status-missing-bg)',
                borderColor: 'var(--status-missing-border)',
              }}
            >
              {error}
            </p>
          )}

          <div className="flex items-center justify-between gap-3">
            {mode && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border"
                style={{
                  backgroundColor: 'var(--bg-subtle)',
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--ink-secondary)',
                }}
              >
                <ShieldCheck className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} aria-hidden />
                {mode === 'backend-api' ? 'Verified via /api/merge-reply' : 'Verified offline'}
                {rejectedCount > 0 ? ` · ${rejectedCount} unverified rejected` : ''}
              </span>
            )}
            <button
              type="button"
              onClick={handleVerifyReply}
              disabled={isChecking}
              className="ml-auto inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-lg text-white cursor-pointer disabled:opacity-60"
              style={{ backgroundColor: 'var(--accent-primary)' }}
            >
              <ShieldCheck className="w-3.5 h-3.5" aria-hidden />
              {isChecking ? 'Verifying sentences...' : 'Verify reply sentences'}
            </button>
          </div>

          {proposals !== null && (
            <div className="space-y-2.5 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
                Proposed Updates ({visibleProposals.length})
              </h3>

              {visibleProposals.length === 0 ? (
                <p className="text-xs py-3" style={{ color: 'var(--ink-secondary)' }}>
                  No verified updates matched the remaining open items in this reply.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {visibleProposals.map((proposal) => {
                    const isAccepted = acceptedIds.has(proposal.item_id);
                    const sourceQuestion = findProposalQuestion(proposal, questions);
                    return (
                      <li
                        key={proposal.item_id}
                        className="rounded-xl border p-3.5 space-y-2"
                        style={{
                          backgroundColor: isAccepted ? 'var(--status-confirmed-bg)' : 'var(--bg-canvas)',
                          borderColor: isAccepted
                            ? 'var(--status-confirmed-border)'
                            : 'var(--border-subtle)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold">
                            <span style={{ color: 'var(--ink-muted)' }}>{proposal.category}:</span>
                            <span style={{ color: 'var(--status-unclear-fg)' }}>
                              {proposal.current_label}
                            </span>
                            <ArrowRight className="w-3 h-3" aria-hidden />
                            <span
                              style={{
                                color:
                                  proposal.proposed_label === 'Confirmed'
                                    ? 'var(--status-confirmed-fg)'
                                    : 'var(--status-unclear-fg)',
                              }}
                            >
                              {proposal.proposed_label}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {isAccepted ? (
                              <span
                                className="inline-flex items-center gap-1 text-xs font-semibold"
                                style={{ color: 'var(--status-confirmed-fg)' }}
                              >
                                <Check className="w-3.5 h-3.5" aria-hidden />
                                Accepted
                              </span>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleAccept(proposal)}
                                  className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg text-white cursor-pointer"
                                  style={{ backgroundColor: 'var(--accent-primary)' }}
                                >
                                  <Check className="w-3.5 h-3.5" aria-hidden />
                                  Accept
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDismiss(proposal.item_id)}
                                  className="text-xs font-medium px-2.5 py-1 rounded-lg border cursor-pointer"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-strong)',
                                    color: 'var(--ink-secondary)',
                                  }}
                                >
                                  Dismiss
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {proposal.proposed_text}
                        </p>

                        <div
                          className="inline-flex items-start gap-1.5 text-xs px-2.5 py-1 rounded-lg border"
                          style={{
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--ink-secondary)',
                          }}
                        >
                          <Quote className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
                          <span>“{proposal.reply_quote}”</span>
                        </div>

                        {sourceQuestion && (
                          <p className="text-xs" style={{ color: 'var(--ink-secondary)' }}>
                            Answered question: <strong>{sourceQuestion.text}</strong>
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
