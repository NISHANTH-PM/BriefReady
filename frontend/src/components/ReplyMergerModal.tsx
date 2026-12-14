import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  HelpCircle,
  History,
  Quote,
  Reply,
  RotateCw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ApiError, mergeClientReply, mergeReplyOffline } from '../api/briefApi';
import type {
  BackendQuestionSnapshot,
  BriefItem,
  ChangeLogEntry,
  ReplyConflictItem,
  ReplyMergeMode,
  ReplyUpdateProposal,
  UnansweredQuestionItem,
} from '../types/brief';

interface ReplyMergerModalProps {
  isOpen: boolean;
  items: BriefItem[];
  questions?: BackendQuestionSnapshot[];
  changeLog: ChangeLogEntry[];
  sampleReply?: string;
  onClose: () => void;
  onAcceptProposal: (proposal: ReplyUpdateProposal) => void;
}

const DEFAULT_SAMPLE_REPLY =
  'Figma files arrive October 10. Pages should load under 1.8 seconds. Maya Lin approves the final site, and Recharge fees are separate from the $4,500 budget.';

interface ProposalCardProps {
  proposal: ReplyUpdateProposal;
  isAccepted: boolean;
  isRejected: boolean;
  onAccept: (proposal: ReplyUpdateProposal) => void;
  onReject: (itemId: string) => void;
  onUndoReject: (itemId: string) => void;
}

const ProposalCard: React.FC<ProposalCardProps> = ({
  proposal,
  isAccepted,
  isRejected,
  onAccept,
  onReject,
  onUndoReject,
}) => {
  const isConfirmedProposal = proposal.proposed_label === 'Confirmed';

  return (
    <li
      className="rounded-xl border p-3.5 space-y-2"
      style={{
        backgroundColor: isAccepted
          ? 'var(--status-confirmed-bg)'
          : isRejected
          ? 'var(--bg-subtle)'
          : 'var(--bg-canvas)',
        borderColor: isAccepted
          ? 'var(--status-confirmed-border)'
          : isConfirmedProposal
          ? 'var(--border-subtle)'
          : 'var(--status-unclear-border)',
        opacity: isRejected ? 0.7 : 1,
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-semibold flex-wrap">
          <span style={{ color: 'var(--ink-muted)' }}>{proposal.category}:</span>
          <span style={{ color: 'var(--status-unclear-fg)' }}>{proposal.current_label}</span>
          <ArrowRight className="w-3 h-3" aria-hidden />
          <span
            style={{
              color: isConfirmedProposal
                ? 'var(--status-confirmed-fg)'
                : 'var(--status-unclear-fg)',
            }}
          >
            {isConfirmedProposal ? 'Confirmed' : 'Partial (Unclear)'}
          </span>
          {proposal.verified && (
            <span
              className="inline-flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded-full border"
              style={{
                backgroundColor: 'var(--status-confirmed-bg)',
                borderColor: 'var(--status-confirmed-border)',
                color: 'var(--status-confirmed-fg)',
              }}
            >
              <ShieldCheck className="w-2.5 h-2.5" aria-hidden />
              Verified
            </span>
          )}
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
          ) : isRejected ? (
            <div className="inline-flex items-center gap-2">
              <span className="text-xs font-semibold" style={{ color: 'var(--ink-muted)' }}>
                Rejected
              </span>
              <button
                type="button"
                onClick={() => onUndoReject(proposal.item_id)}
                className="text-xs font-semibold underline cursor-pointer"
                style={{ color: 'var(--accent-primary)' }}
              >
                Undo
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                onClick={() => onAccept(proposal)}
                className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-lg text-white cursor-pointer"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <Check className="w-3.5 h-3.5" aria-hidden />
                Accept
              </button>
              <button
                type="button"
                onClick={() => onReject(proposal.item_id)}
                className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-lg border cursor-pointer"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-strong)',
                  color: 'var(--ink-secondary)',
                }}
              >
                <X className="w-3 h-3" aria-hidden />
                Reject
              </button>
            </>
          )}
        </div>
      </div>

      <p className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
        {proposal.proposed_text}
      </p>

      <p className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
        {proposal.reason}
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
};

export const ReplyMergerModal: React.FC<ReplyMergerModalProps> = ({
  isOpen,
  items,
  questions,
  changeLog,
  sampleReply,
  onClose,
  onAcceptProposal,
}) => {
  const [replyText, setReplyText] = useState('');
  const [isChecking, setIsChecking] = useState(false);
  const [proposals, setProposals] = useState<ReplyUpdateProposal[] | null>(null);
  const [unansweredQuestions, setUnansweredQuestions] = useState<UnansweredQuestionItem[]>([]);
  const [conflictingInfo, setConflictingInfo] = useState<ReplyConflictItem[]>([]);
  const [rejectedUpdates, setRejectedUpdates] = useState<
    Array<{ id: string; category: string; text: string; quote: string | null; error_codes: string[]; reason: string }>
  >([]);
  const [sentencesCount, setSentencesCount] = useState<number>(0);
  const [rejectedItemIds, setRejectedItemIds] = useState<Set<string>>(new Set());
  const [acceptedIds, setAcceptedIds] = useState<Set<string>>(new Set());
  const [mode, setMode] = useState<ReplyMergeMode | null>(null);
  const [fallbackReason, setFallbackReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [canRetry, setCanRetry] = useState(false);
  const [canOfflineFallback, setCanOfflineFallback] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const acceptedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isChecking) onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isOpen, isChecking, onClose]);

  useEffect(() => {
    if (!isOpen && abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const openItemsCount = items.filter((i) => i.status !== 'confirmed').length;

  const handleVerifyReply = async () => {
    if (isChecking) return;
    setError(null);
    setCanRetry(false);
    setCanOfflineFallback(false);
    const trimmed = replyText.trim();
    if (!trimmed) {
      setError('Paste a client reply message before verifying.');
      return;
    }
    if (trimmed.length > 8000) {
      setError(`Client reply is ${trimmed.length.toLocaleString()} characters (max 8,000). Please shorten it.`);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsChecking(true);
    try {
      const result = await mergeClientReply(items, trimmed, {
        questions,
        signal: controller.signal,
      });
      setProposals(result.proposed_updates);
      setUnansweredQuestions(result.unanswered_questions ?? []);
      setConflictingInfo(result.conflicting_information ?? []);
      setRejectedUpdates(result.rejected_updates ?? []);
      setSentencesCount(result.sentences?.length ?? 0);
      setMode(result.mode);
      setFallbackReason(result.fallback_reason ?? null);
      acceptedRef.current = new Set();
      setRejectedItemIds(new Set());
      setAcceptedIds(new Set());
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code !== 'CANCELLED') {
          setError(err.message);
          setCanRetry(err.code !== 'VALIDATION');
          setCanOfflineFallback(err.canUseOfflineFallback);
        }
      } else {
        setError('Could not verify reply sentences against the backend. Please retry.');
        setCanRetry(true);
        setCanOfflineFallback(true);
      }
    } finally {
      abortRef.current = null;
      setIsChecking(false);
    }
  };

  const handleOfflineFallback = () => {
    const trimmed = replyText.trim();
    if (!trimmed) return;
    setError(null);
    setCanOfflineFallback(false);
    const result = mergeReplyOffline(items, trimmed, questions);
    setProposals(result.proposed_updates);
    setUnansweredQuestions(result.unanswered_questions ?? []);
    setConflictingInfo(result.conflicting_information ?? []);
    setRejectedUpdates([]);
    setSentencesCount(result.sentences?.length ?? 0);
    setMode('offline-verifier');
    setFallbackReason('Backend was unreachable; using local deterministic rules preview.');
    acceptedRef.current = new Set();
    setRejectedItemIds(new Set());
    setAcceptedIds(new Set());
  };

  const handleAccept = (proposal: ReplyUpdateProposal) => {
    if (acceptedRef.current.has(proposal.item_id) || acceptedIds.has(proposal.item_id) || isChecking) return;
    acceptedRef.current.add(proposal.item_id);
    onAcceptProposal(proposal);
    setAcceptedIds((prev) => new Set(prev).add(proposal.item_id));
    setRejectedItemIds((prev) => {
      const next = new Set(prev);
      next.delete(proposal.item_id);
      return next;
    });
  };

  const handleReject = (itemId: string) => {
    if (acceptedRef.current.has(itemId) || acceptedIds.has(itemId) || isChecking) return;
    setRejectedItemIds((prev) => new Set(prev).add(itemId));
  };

  const handleUndoReject = (itemId: string) => {
    setRejectedItemIds((prev) => {
      const next = new Set(prev);
      next.delete(itemId);
      return next;
    });
  };

  const confirmedProposals = (proposals ?? []).filter((p) => p.proposed_label === 'Confirmed');
  const partialProposals = (proposals ?? []).filter((p) => p.proposed_label !== 'Confirmed');
  const pendingConfirmed = confirmedProposals.filter(
    (p) => !acceptedIds.has(p.item_id) && !rejectedItemIds.has(p.item_id)
  );

  const modeBadgeLabel =
    mode === 'backend-llm'
      ? 'AI + Sentence Verified'
      : mode === 'backend-rules-fallback'
      ? 'Rules Fallback (Not AI)'
      : mode === 'backend-mock'
      ? 'Backend Mock Mode (Not Live AI)'
      : 'Offline Preview (Not AI-Verified)';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(20, 28, 24, 0.55)' }}
      onClick={() => {
        if (!isChecking) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="reply-merger-title"
        className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl border overflow-hidden"
        style={{
          backgroundColor: 'var(--bg-surface)',
          borderColor: 'var(--border-strong)',
          boxShadow: 'var(--shadow-elevated)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between gap-3 shrink-0"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Reply className="w-4 h-4 shrink-0" style={{ color: 'var(--accent-primary)' }} aria-hidden />
            <h2
              id="reply-merger-title"
              className="text-sm sm:text-base font-semibold truncate"
              style={{ color: 'var(--ink-primary)' }}
            >
              Verify &amp; Merge Client Reply
            </h2>
          </div>

          <button
            type="button"
            disabled={isChecking}
            onClick={onClose}
            aria-label="Close reply merger modal"
            className="p-1.5 rounded-lg border cursor-pointer disabled:opacity-50"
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
              <strong>Accept</strong> or <strong>Reject</strong>. ({openItemsCount} open{' '}
              {openItemsCount === 1 ? 'item' : 'items'} remaining)
            </p>
            <button
              type="button"
              disabled={isChecking}
              onClick={() => {
                setReplyText(sampleReply || DEFAULT_SAMPLE_REPLY);
                setError(null);
                setCanOfflineFallback(false);
              }}
              className="text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer disabled:opacity-50"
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
              disabled={isChecking}
              onChange={(e) => {
                setReplyText(e.target.value);
                if (error) {
                  setError(null);
                  setCanOfflineFallback(false);
                }
              }}
              placeholder="Paste the client's reply email or chat message here..."
              className="w-full rounded-xl border p-3 text-sm leading-relaxed disabled:opacity-70"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: error ? 'var(--status-missing-border)' : 'var(--border-strong)',
                color: 'var(--ink-primary)',
              }}
            />
          </div>

          {error && (
            <div
              role="alert"
              className="text-xs px-3 py-2.5 rounded-lg border space-y-2"
              style={{
                color: 'var(--status-missing-fg)',
                backgroundColor: 'var(--status-missing-bg)',
                borderColor: 'var(--status-missing-border)',
              }}
            >
              <p className="font-semibold">{error}</p>
              {(canRetry || canOfflineFallback) && (
                <div className="flex flex-wrap items-center gap-2">
                  {canRetry && (
                    <button
                      type="button"
                      disabled={isChecking}
                      onClick={handleVerifyReply}
                      className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-md border cursor-pointer"
                      style={{
                        backgroundColor: 'var(--bg-surface)',
                        borderColor: 'var(--status-missing-border)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      <RotateCw className="w-3 h-3" aria-hidden />
                      Retry
                    </button>
                  )}
                  {canOfflineFallback && (
                    <button
                      type="button"
                      disabled={isChecking}
                      onClick={handleOfflineFallback}
                      className="inline-flex items-center gap-1 text-xs font-medium px-2.5 py-1 rounded-md border cursor-pointer"
                      style={{
                        backgroundColor: 'transparent',
                        borderColor: 'var(--border-strong)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      Use offline sentence verifier (not AI)
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            {mode && (
              <span
                className="inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border"
                style={{
                  backgroundColor:
                    mode === 'backend-llm' ? 'var(--status-confirmed-bg)' : 'var(--status-unclear-bg)',
                  borderColor:
                    mode === 'backend-llm' ? 'var(--status-confirmed-border)' : 'var(--status-unclear-border)',
                  color:
                    mode === 'backend-llm' ? 'var(--status-confirmed-fg)' : 'var(--status-unclear-fg)',
                }}
              >
                {mode === 'backend-llm' ? (
                  <ShieldCheck className="w-3.5 h-3.5" aria-hidden />
                ) : (
                  <AlertTriangle className="w-3.5 h-3.5" aria-hidden />
                )}
                {modeBadgeLabel}
                {rejectedUpdates.length > 0 ? ` · ${rejectedUpdates.length} unverified blocked` : ''}
              </span>
            )}

            <div className="ml-auto flex items-center gap-2">
              {isChecking && (
                <button
                  type="button"
                  onClick={() => abortRef.current?.abort()}
                  className="text-xs font-semibold px-3 py-2 rounded-lg border cursor-pointer"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={handleVerifyReply}
                disabled={isChecking}
                className="inline-flex items-center gap-1.5 text-xs font-semibold px-4 py-2 rounded-lg text-white cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                style={{ backgroundColor: 'var(--accent-primary)' }}
              >
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden />
                {isChecking ? 'Verifying sentences...' : 'Verify reply'}
              </button>
            </div>
          </div>

          {fallbackReason && (
            <p
              role="status"
              className="text-xs px-3 py-2 rounded-lg border"
              style={{
                backgroundColor: 'var(--status-unclear-bg)',
                borderColor: 'var(--status-unclear-border)',
                color: 'var(--status-unclear-fg)',
              }}
            >
              Fallback notice: {fallbackReason}
            </p>
          )}

          {proposals !== null && (
            <div className="space-y-4 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              {/* 4-Classification Summary Strip */}
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border"
                  style={{
                    backgroundColor: 'var(--status-confirmed-bg)',
                    borderColor: 'var(--status-confirmed-border)',
                    color: 'var(--status-confirmed-fg)',
                  }}
                >
                  Confirmed ({confirmedProposals.length})
                </span>
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border"
                  style={{
                    backgroundColor: 'var(--status-unclear-bg)',
                    borderColor: 'var(--status-unclear-border)',
                    color: 'var(--status-unclear-fg)',
                  }}
                >
                  Partial / Unclear ({partialProposals.length})
                </span>
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-strong)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  Unanswered ({unansweredQuestions.length})
                </span>
                <span
                  className="inline-flex items-center gap-1 text-[11px] font-semibold px-2.5 py-1 rounded-full border"
                  style={{
                    backgroundColor:
                      conflictingInfo.length > 0 ? 'var(--status-missing-bg)' : 'var(--bg-subtle)',
                    borderColor:
                      conflictingInfo.length > 0 ? 'var(--status-missing-border)' : 'var(--border-strong)',
                    color:
                      conflictingInfo.length > 0 ? 'var(--status-missing-fg)' : 'var(--ink-secondary)',
                  }}
                >
                  Conflicting ({conflictingInfo.length})
                </span>
              </div>

              {/* 4. Conflicting Information */}
              {conflictingInfo.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5">
                    <AlertTriangle
                      className="w-3.5 h-3.5"
                      style={{ color: 'var(--status-missing-fg)' }}
                      aria-hidden
                    />
                    <h3
                      className="text-xs font-bold uppercase tracking-wider"
                      style={{ color: 'var(--status-missing-fg)' }}
                    >
                      Conflicting Information ({conflictingInfo.length})
                    </h3>
                  </div>
                  <ul className="space-y-2">
                    {conflictingInfo.map((conflict) => (
                      <li
                        key={conflict.id}
                        className="rounded-xl border p-3.5 space-y-2 text-xs"
                        style={{
                          backgroundColor: 'var(--status-missing-bg)',
                          borderColor: 'var(--status-missing-border)',
                        }}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span
                            className="font-bold uppercase tracking-wider text-[11px]"
                            style={{ color: 'var(--status-missing-fg)' }}
                          >
                            {conflict.category} ·{' '}
                            {conflict.is_explicit_revision
                              ? 'Explicit revision to confirmed item'
                              : 'Contradicts confirmed item'}
                          </span>
                        </div>
                        <p className="font-medium leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
                          {conflict.explanation}
                        </p>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                          <div
                            className="rounded-lg border p-2 space-y-1"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--status-confirmed-border)',
                            }}
                          >
                            <div
                              className="text-[10px] font-bold uppercase tracking-wider"
                              style={{ color: 'var(--status-confirmed-fg)' }}
                            >
                              Existing Confirmed
                            </div>
                            <p className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                              {conflict.existing_value}
                            </p>
                            {conflict.existing_quote && (
                              <p style={{ color: 'var(--ink-secondary)' }}>“{conflict.existing_quote}”</p>
                            )}
                          </div>
                          <div
                            className="rounded-lg border p-2 space-y-1"
                            style={{
                              backgroundColor: 'var(--bg-surface)',
                              borderColor: 'var(--status-missing-border)',
                            }}
                          >
                            <div
                              className="text-[10px] font-bold uppercase tracking-wider"
                              style={{ color: 'var(--status-missing-fg)' }}
                            >
                              New Reply Quote
                            </div>
                            <p style={{ color: 'var(--ink-primary)' }}>“{conflict.reply_quote}”</p>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* 1. Confirmed Answers */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--status-confirmed-fg)' }}>
                    Confirmed Answers ({confirmedProposals.length})
                  </h3>
                  {pendingConfirmed.length > 1 && (
                    <button
                      type="button"
                      onClick={() => pendingConfirmed.forEach(handleAccept)}
                      className="text-xs font-semibold px-2.5 py-1 rounded-lg border cursor-pointer"
                      style={{
                        backgroundColor: 'var(--accent-primary-soft)',
                        borderColor: 'var(--accent-primary-border)',
                        color: 'var(--accent-primary)',
                      }}
                    >
                      Accept all confirmed ({pendingConfirmed.length})
                    </button>
                  )}
                </div>

                {confirmedProposals.length === 0 ? (
                  <div
                    className="rounded-xl border p-3.5 text-xs space-y-1"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <p className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      No new confirmed answers matched open items.
                    </p>
                    <p>
                      Checked {sentencesCount} {sentencesCount === 1 ? 'sentence' : 'sentences'} against{' '}
                      {openItemsCount} open {openItemsCount === 1 ? 'item' : 'items'}.
                    </p>
                  </div>
                ) : (
                  <ul className="space-y-2.5">
                    {confirmedProposals.map((proposal) => (
                      <ProposalCard
                        key={proposal.item_id}
                        proposal={proposal}
                        isAccepted={acceptedIds.has(proposal.item_id)}
                        isRejected={rejectedItemIds.has(proposal.item_id)}
                        onAccept={handleAccept}
                        onReject={handleReject}
                        onUndoReject={handleUndoReject}
                      />
                    ))}
                  </ul>
                )}
              </div>

              {/* 2. Partial Answers (Unclear) */}
              {partialProposals.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--status-unclear-fg)' }}>
                    Partial Answers — Still Unclear ({partialProposals.length})
                  </h3>
                  <ul className="space-y-2.5">
                    {partialProposals.map((proposal) => (
                      <ProposalCard
                        key={proposal.item_id}
                        proposal={proposal}
                        isAccepted={acceptedIds.has(proposal.item_id)}
                        isRejected={rejectedItemIds.has(proposal.item_id)}
                        onAccept={handleAccept}
                        onReject={handleReject}
                        onUndoReject={handleUndoReject}
                      />
                    ))}
                  </ul>
                </div>
              )}

              {/* 3. Unanswered Questions */}
              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <HelpCircle className="w-3.5 h-3.5" style={{ color: 'var(--ink-muted)' }} aria-hidden />
                  <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
                    Unanswered Questions ({unansweredQuestions.length})
                  </h3>
                </div>
                {unansweredQuestions.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--status-confirmed-fg)' }}>
                    All tracked open questions were addressed by this reply.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {unansweredQuestions.map((uq, idx) => (
                      <li
                        key={uq.question_id || uq.item_id || `uq-${idx}`}
                        className="rounded-lg border px-3 py-2 text-xs flex items-start gap-2"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        <span
                          className="text-[10px] font-bold uppercase px-1.5 py-0.5 rounded shrink-0"
                          style={{
                            backgroundColor:
                              uq.priority === 'must' ? 'var(--status-missing-bg)' : 'var(--bg-subtle)',
                            color:
                              uq.priority === 'must' ? 'var(--status-missing-fg)' : 'var(--ink-secondary)',
                          }}
                        >
                          {uq.priority === 'must' ? 'Must ask' : uq.priority === 'nice' ? 'Nice' : uq.category}
                        </span>
                        <span className="text-[11px] font-semibold shrink-0" style={{ color: 'var(--ink-muted)' }}>
                          {uq.category}:
                        </span>
                        <span className="leading-snug">{uq.question_text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {rejectedUpdates.length > 0 && (
                <div
                  className="rounded-xl border p-3 space-y-1.5 text-xs"
                  style={{
                    backgroundColor: 'var(--status-missing-bg)',
                    borderColor: 'var(--status-missing-border)',
                    color: 'var(--status-missing-fg)',
                  }}
                >
                  <p className="font-bold">
                    Blocked unverified claims ({rejectedUpdates.length})
                  </p>
                  {rejectedUpdates.map((rej) => (
                    <p key={rej.id} style={{ color: 'var(--ink-primary)' }}>
                      <span className="font-semibold">{rej.category}:</span> {rej.reason}
                      {rej.quote ? ` (“${rej.quote}”)` : ''}
                    </p>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Persistent Change History */}
          {changeLog.length > 0 && (
            <div className="space-y-2 pt-3 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="flex items-center gap-1.5">
                <History className="w-3.5 h-3.5" style={{ color: 'var(--accent-primary)' }} aria-hidden />
                <h3 className="text-xs font-bold uppercase tracking-wider" style={{ color: 'var(--ink-muted)' }}>
                  Change History ({changeLog.length})
                </h3>
              </div>
              <ul className="space-y-1.5">
                {changeLog.map((entry) => (
                  <li
                    key={entry.id}
                    className="rounded-lg border px-3 py-2 text-xs space-y-0.5"
                    style={{
                      backgroundColor: 'var(--status-confirmed-bg)',
                      borderColor: 'var(--status-confirmed-border)',
                    }}
                  >
                    <div className="font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {entry.category}:{' '}
                      <span style={{ color: 'var(--ink-muted)' }}>{entry.previous_label}</span> →{' '}
                      <span style={{ color: 'var(--status-confirmed-fg)' }}>{entry.new_label}</span>
                    </div>
                    <div style={{ color: 'var(--ink-secondary)' }}>
                      “{entry.reply_quote}” updated “{entry.previous_value}” → “{entry.new_value}”
                    </div>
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
