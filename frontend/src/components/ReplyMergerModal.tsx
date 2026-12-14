import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Quote, Reply, ShieldCheck, X } from 'lucide-react';
import { mergeClientReply } from '../api/briefApi';
import type { QuestionItem, RejectedClaim } from '../types/api';
import type { BriefItem, ReplyUpdateProposal } from '../types/brief';
import { createInFlightGuard } from '../utils/singleFlight';

interface ReplyMergerModalProps {
  isOpen: boolean;
  items: BriefItem[];
  /**
   * Current clarification questions from the backend analysis, forwarded to /api/merge-reply
   * so the backend can attach `source_question_id` provenance to a verified proposal.
   */
  questions?: QuestionItem[];
  onClose: () => void;
  onAcceptProposal: (proposal: ReplyUpdateProposal) => void;
  /** Record an explicit user rejection of a proposal (the brief item is left unchanged). */
  onRejectProposal?: (proposal: ReplyUpdateProposal) => void;
  /** Report freshly-verified proposals so they can be tracked as pending in the history. */
  onProposalsVerified?: (proposals: ReplyUpdateProposal[]) => void;
}

const SAMPLE_REPLY =
  'Figma files arrive October 10. Pages should load under 1.8 seconds. Maya Lin approves the final site, and Recharge fees are separate from the $4,500 budget.';

export const ReplyMergerModal: React.FC<ReplyMergerModalProps> = ({
  isOpen,
  items,
  questions,
  onClose,
  onAcceptProposal,
  onRejectProposal,
  onProposalsVerified,
}) => {
  const [replyText, setReplyText] = useState('');
  const [isChecking, setIsChecking] = useState(false);
  const [proposals, setProposals] = useState<ReplyUpdateProposal[] | null>(null);
  const [dismissedIds, setDismissedIds] = useState<Set<string>>(new Set());
  const [acceptedIds, setAcceptedIds] = useState<Set<string>>(new Set());
  const [rejectedUpdates, setRejectedUpdates] = useState<RejectedClaim[]>([]);
  const [rejectedCount, setRejectedCount] = useState(0);
  const [mode, setMode] = useState<'backend-api' | 'offline-verifier' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Synchronous duplicate-submission guard: `disabled={isChecking}` only takes effect on the
  // next render, so a fast double activation could otherwise verify the same reply twice.
  const verifyGuardRef = useRef(createInFlightGuard());
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        abortRef.current?.abort();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, onClose]);

  // Closing the modal cancels any in-flight merge: the user is no longer waiting for it and
  // a late answer must not repopulate a closed dialog. Unmount does the same.
  useEffect(() => {
    if (!isOpen) abortRef.current?.abort();
  }, [isOpen]);

  useEffect(() => () => abortRef.current?.abort(), []);

  if (!isOpen) return null;

  const handleClose = () => {
    abortRef.current?.abort();
    onClose();
  };

  const handleVerifyReply = async () => {
    setError(null);
    if (!replyText.trim()) {
      setError('Paste a client reply message before verifying.');
      return;
    }
    if (!verifyGuardRef.current.tryAcquire()) return;

    const controller = new AbortController();
    abortRef.current = controller;
    setIsChecking(true);
    try {
      const result = await mergeClientReply(
        items,
        replyText,
        questions ?? [],
        undefined,
        controller.signal
      );
      // A cancelled request is not an error and must not repopulate the dialog.
      if (controller.signal.aborted) return;
      setProposals(result.proposed_updates);
      setRejectedUpdates(result.rejected_updates);
      setRejectedCount(result.rejected_count);
      setMode(result.mode);
      setDismissedIds(new Set());
      setAcceptedIds(new Set());
      // Track the verified proposals as pending so they are visible in the change history
      // until the user decides. Nothing is applied to the brief.
      onProposalsVerified?.(result.proposed_updates);
    } catch (err) {
      if (controller.signal.aborted) return;
      // Surface the typed API error (including 400/429 detail and timeouts) instead of a
      // generic message. A timed-out merge is never retried automatically.
      setError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not verify reply sentences. Please try again.'
      );
    } finally {
      verifyGuardRef.current.release();
      if (abortRef.current === controller) abortRef.current = null;
      setIsChecking(false);
    }
  };

  const handleAccept = (proposal: ReplyUpdateProposal) => {
    onAcceptProposal(proposal);
    setAcceptedIds((prev) => new Set(prev).add(proposal.item_id));
  };

  const handleDismiss = (itemId: string) => {
    setDismissedIds((prev) => new Set(prev).add(itemId));
  };

  // Explicit rejection: records the decision (leaving the brief untouched) and removes the
  // proposal from the pending list.
  const handleReject = (proposal: ReplyUpdateProposal) => {
    onRejectProposal?.(proposal);
    handleDismiss(proposal.item_id);
  };

  const visibleProposals = (proposals ?? []).filter(
    (p) => !dismissedIds.has(p.item_id)
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(20, 28, 24, 0.55)' }}
      onClick={handleClose}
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
            onClick={handleClose}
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
                                  onClick={() => handleReject(proposal)}
                                  className="text-xs font-medium px-2.5 py-1 rounded-lg border cursor-pointer"
                                  style={{
                                    backgroundColor: 'var(--bg-surface)',
                                    borderColor: 'var(--border-strong)',
                                    color: 'var(--ink-secondary)',
                                  }}
                                >
                                  Reject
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
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {rejectedUpdates.length > 0 && (
            <div className="space-y-2.5 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
                Rejected Updates ({rejectedUpdates.length})
              </h3>
              <ul className="space-y-2.5">
                {rejectedUpdates.map((rejected) => (
                  <li
                    key={rejected.id}
                    className="rounded-xl border p-3.5 space-y-2"
                    style={{
                      backgroundColor: 'var(--status-missing-bg)',
                      borderColor: 'var(--status-missing-border)',
                    }}
                  >
                    <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold">
                      <span style={{ color: 'var(--ink-muted)' }}>{rejected.category}:</span>
                      <span style={{ color: 'var(--status-missing-fg)' }}>{rejected.reason}</span>
                    </div>
                    <p className="text-sm" style={{ color: 'var(--ink-secondary)' }}>
                      {rejected.text}
                    </p>
                    {rejected.quote && (
                      <div
                        className="inline-flex items-start gap-1.5 text-xs px-2.5 py-1 rounded-lg border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        <Quote className="w-3 h-3 mt-0.5 shrink-0" aria-hidden />
                        <span>“{rejected.quote}”</span>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
