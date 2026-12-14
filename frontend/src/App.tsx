import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  FileCheck2,
  HelpCircle,
  Layers,
  Lightbulb,
  Lock,
  Mail,
  MessageSquare,
  Moon,
  Reply,
  Smartphone,
  Sun,
} from 'lucide-react';
import { BrandMark } from './components/BrandMark';
import { ClientQuestionsTab } from './components/ClientQuestionsTab';
import { DeliverablesTab } from './components/DeliverablesTab';
import { DraftBriefTab } from './components/DraftBriefTab';
import { LoadingStepper } from './components/LoadingStepper';
import { ReplyMergerModal } from './components/ReplyMergerModal';
import { SourcePane } from './components/SourcePane';
import { TrustBar } from './components/TrustBar';
import {
  deriveFallbackQuestions,
  resolveClientMessage,
  seedContradictionReviews,
  seedQuestionSelections,
  summarizeGuidance,
  toggleContradictionReview,
} from './api/backendView';
import { toBriefMetrics } from './api/briefApi';
import { ExtractionError, extractBrief } from './engine/extractor';
import { computeBriefMetrics } from './engine/verifier';
import type { AnalyzeResponse } from './types/api';
import type {
  ApiFallbackInfo,
  BriefItem,
  BriefStatus,
  ChangeHistoryEntry,
  ContradictionItem,
  ExtractorMode,
  LoadingStage,
  MessageTone,
  ReplyUpdateProposal,
  VerificationSummary,
} from './types/brief';
import {
  applyAcceptedProposal,
  deriveAcceptedChangesOverlay,
} from './utils/acceptedChanges';
import {
  normalizeHistory,
  recordPendingProposals,
  recordRejectedProposal,
} from './utils/changeHistory';
import { createInFlightGuard } from './utils/singleFlight';
import { buildQuestionMessage, selectQuestions } from './utils/messageFormatter';
import { buildEmailShareUrl, buildSmsShareUrl, buildWhatsAppShareUrl } from './utils/shareLinks';
import { clearDraft, loadDraft, saveDraft } from './utils/storage';

type WorkspaceTab = 'questions' | 'brief' | 'deliverables';
type MobilePane = 'message' | 'brief';

const WORKSPACE_TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'questions', label: 'Client Questions' },
  { id: 'brief', label: 'Draft Brief' },
  { id: 'deliverables', label: 'Deliverables Checklist' },
];

/** Display labels for the active client-message tone. */
const MESSAGE_TONE_LABELS: Record<MessageTone, string> = {
  whatsapp: 'WhatsApp',
  email: 'Email',
  sms: 'SMS',
};

export function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>('light');

  const initialSaved = typeof window !== 'undefined' ? loadDraft() : null;
  const [paneMode, setPaneMode] = useState<'input' | 'analyzed'>(
    initialSaved && initialSaved.items.length > 0 ? 'analyzed' : 'input'
  );
  const [sourceText, setSourceText] = useState<string>(initialSaved?.sourceText ?? '');
  const [items, setItems] = useState<BriefItem[]>(initialSaved?.items ?? []);
  const [verification, setVerification] = useState<VerificationSummary | null>(
    initialSaved?.verification ?? null
  );
  const [contradictions, setContradictions] = useState<ContradictionItem[]>(
    initialSaved?.contradictions ?? []
  );
  const [extractorMode, setExtractorMode] = useState<ExtractorMode>(
    initialSaved?.extractorMode ?? 'heuristic'
  );
  const [apiFallback, setApiFallback] = useState<ApiFallbackInfo | null>(null);
  // Complete backend response preserved as the source of truth (null when offline fallback was
  // used). Restored from the saved draft so a reload keeps backend-derived questions, checklist,
  // brief fields, contradictions, guidance, messages and metrics instead of falling back to
  // offline-derived views. `loadDraft` drops a malformed persisted response (returns undefined).
  const [backendApi, setBackendApi] = useState<AnalyzeResponse | null>(
    initialSaved?.backendApi ?? null
  );
  // Local "reviewed" acknowledgements for backend contradictions, keyed by contradiction id.
  // Purely a UI acknowledgement: it never mutates the backend response and never marks a
  // contradiction as resolved (the backend supports no such workflow).
  const [contradictionReviews, setContradictionReviews] = useState<Record<string, boolean>>({});
  // Immutable record of client-reply proposal decisions (accepted / rejected / pending).
  // Restored from the saved draft; `normalizeHistory` tolerates older drafts without the field.
  const [changeHistory, setChangeHistory] = useState<ChangeHistoryEntry[]>(() =>
    normalizeHistory(initialSaved?.history)
  );

  const [loadingStage, setLoadingStage] = useState<LoadingStage>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  // Synchronous duplicate-submission guard for analysis. `loadingStage` is React state and
  // therefore not updated until the next render, so a rapid double click could otherwise
  // start two analyses (and let the older result overwrite the newer one).
  const analyzeGuardRef = useRef(createInFlightGuard());

  const [activeTab, setActiveTab] = useState<WorkspaceTab>('brief');
  const [statusFilter, setStatusFilter] = useState<'all' | BriefStatus>('all');
  const [mobilePane, setMobilePane] = useState<MobilePane>('message');
  const [activeItemId, setActiveItemId] = useState<string | null>(null);
  const [hoveredItemId, setHoveredItemId] = useState<string | null>(null);
  const [replayKey, setReplayKey] = useState(0);
  const [replyModalOpen, setReplyModalOpen] = useState(false);

  const [messageTone, setMessageTone] = useState<MessageTone>('whatsapp');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  // Per-question selection for the client message. `false` deselects a question; anything else
  // (including a missing key) counts as selected, mirroring the Round1 `questionChecks` contract.
  const [questionSelections, setQuestionSelections] = useState<Record<string, boolean>>({});

  // The exact questions shown in the Client Questions tab: backend questions when the API supplied
  // them, otherwise the item-derived fallback. Kept in one place so the checkbox list, selection
  // seeding and message composition all refer to the same questions.
  const clientQuestions = useMemo<Array<{ id: string; text: string }>>(() => {
    const backendQuestions = backendApi?.questions;
    if (backendQuestions && backendQuestions.length > 0) return backendQuestions;
    return deriveFallbackQuestions(items);
  }, [backendApi, items]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  useEffect(() => {
    if (paneMode === 'analyzed' && items.length > 0 && sourceText.trim()) {
      saveDraft({
        sourceText,
        items,
        verification,
        contradictions,
        extractorMode,
        history: changeHistory,
        backendApi: backendApi ?? undefined,
        updatedAt: Date.now(),
      });
    } else if (!sourceText.trim()) {
      clearDraft();
    }
  }, [
    paneMode,
    sourceText,
    items,
    verification,
    contradictions,
    extractorMode,
    changeHistory,
    backendApi,
  ]);

  useEffect(() => {
    // Re-seed review acknowledgements for every new analysis so a later analysis never inherits
    // "reviewed" state from an earlier one, even when contradiction ids overlap. Keyed on the
    // backend response, so any new /api/analyze result rebuilds the map from scratch.
    setContradictionReviews(seedContradictionReviews(backendApi?.contradictions ?? []));
  }, [backendApi]);

  useEffect(() => {
    // Re-seed per-question selection for every new analysis so a deselect from an earlier
    // analysis never leaks into a later one. Keyed on the question list, which is fresh on each
    // /api/analyze result (and rebuilds from items in the offline fallback).
    setQuestionSelections(seedQuestionSelections(clientQuestions));
  }, [clientQuestions]);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? null : prev));
    }, 2400);
  }, []);

  const handleCopy = useCallback(
    async (text: string, key: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopiedKey(key);
        showToast('Copied to clipboard');
        window.setTimeout(() => {
          setCopiedKey((prev) => (prev === key ? null : prev));
        }, 1800);
      } catch {
        showToast('Clipboard permission blocked — select & copy manually');
      }
    },
    [showToast]
  );

  const handleBuildBrief = useCallback(
    async (overrideText?: string) => {
      const targetText = overrideText ?? sourceText;
      // Ignore repeat activations while a request is already in flight. Crucially this check
      // happens before any state reset so a second click cannot clear the current brief.
      if (!analyzeGuardRef.current.tryAcquire()) return;

      try {
        setErrorMsg(null);
        setApiFallback(null);
        setBackendApi(null);
        if (!targetText.trim()) {
          setErrorMsg('Paste a client message or pick one of the sample chips above.');
          return;
        }

        const prefersReduced =
          typeof window !== 'undefined' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        const stepDelay = prefersReduced ? 30 : 220;

        setLoadingStage('extracting');
        await new Promise((r) => setTimeout(r, stepDelay));

        setLoadingStage('verifying');
        await new Promise((r) => setTimeout(r, stepDelay));

        try {
          const result = await extractBrief(targetText);
          setLoadingStage('done');
          await new Promise((r) => setTimeout(r, prefersReduced ? 20 : 140));

          setSourceText(targetText);
          setItems(result.items);
          setVerification(result.verification);
          setContradictions(result.contradictions ?? []);
          setExtractorMode(result.extractorMode);
          setApiFallback(result.fallback ?? null);
          setBackendApi(result.api ?? null);
          // A new analysis starts with a clean change history so it never inherits the
          // decisions of a previous analysis.
          setChangeHistory(normalizeHistory(null));
          setPaneMode('analyzed');
          setStatusFilter('all');
          setActiveTab('brief');
          setMobilePane('brief');
          setActiveItemId(null);
          setLoadingStage('idle');
        } catch (err) {
          setLoadingStage('idle');
          if (err instanceof ExtractionError) {
            setErrorMsg(err.message);
          } else {
            setErrorMsg('Something went wrong while verifying the brief. Please try again.');
          }
        }
      } finally {
        analyzeGuardRef.current.release();
      }
    },
    [sourceText]
  );

  const handleUpdateItemValue = (itemId: string, newValue: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const isConfirmedNow = newValue !== 'To be confirmed';
        return {
          ...item,
          value: newValue,
          status: isConfirmedNow ? 'confirmed' : 'missing',
          edited_by_user: true,
        };
      })
    );
    showToast('Field updated');
  };

  const handleToggleStatus = (itemId: string) => {
    setItems((prev) =>
      prev.map((item) => {
        if (item.id !== itemId) return item;
        const nextStatus: BriefStatus = item.status === 'unclear' ? 'confirmed' : 'unclear';
        showToast(nextStatus === 'confirmed' ? 'Status updated to Confirmed' : 'Status updated to Unclear');
        return {
          ...item,
          status: nextStatus,
          edited_by_user: true,
        };
      })
    );
  };

  const handleToggleCheck = (itemId: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.id === itemId ? { ...item, checked: !item.checked } : item
      )
    );
  };

  // Local reviewed/undo acknowledgement for a backend contradiction (never mutates backend data).
  const handleToggleContradictionReview = useCallback((id: string) => {
    setContradictionReviews((prev) => toggleContradictionReview(prev, id));
  }, []);

  const handleSelectItem = (itemId: string) => {
    setActiveItemId(itemId);
    setActiveTab('brief');
  };

  const handleAcceptReplyProposal = (proposal: ReplyUpdateProposal) => {
    // Apply the item transition and record the immutable decision together so the two can never
    // disagree about the item's real prior state.
    const next = applyAcceptedProposal(items, changeHistory, proposal, Date.now());
    setItems(next.items);
    setChangeHistory(next.history);
    showToast('Brief updated from verified reply');
  };

  // A user rejecting a proposal: record the decision only. The brief item is never changed.
  const handleRejectReplyProposal = (proposal: ReplyUpdateProposal) => {
    const item = items.find((i) => i.id === proposal.item_id) ?? null;
    setChangeHistory((prev) => recordRejectedProposal(prev, item, proposal, null, Date.now()));
    showToast('Proposal rejected');
  };

  // Record freshly-verified proposals as pending so they appear in the change history while
  // still awaiting a decision. Nothing is applied to the brief here.
  const handleProposalsVerified = (proposals: ReplyUpdateProposal[]) => {
    setChangeHistory((prev) => recordPendingProposals(prev, items, proposals));
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const idx = WORKSPACE_TABS.findIndex((t) => t.id === activeTab);
    if (idx < 0) return;
    let nextIdx = -1;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % WORKSPACE_TABS.length;
    if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + WORKSPACE_TABS.length) % WORKSPACE_TABS.length;
    if (e.key === 'Home') nextIdx = 0;
    if (e.key === 'End') nextIdx = WORKSPACE_TABS.length - 1;
    if (nextIdx >= 0) {
      e.preventDefault();
      const nextTab = WORKSPACE_TABS[nextIdx];
      setActiveTab(nextTab.id);
      document.getElementById(`tab-${nextTab.id}`)?.focus();
    }
  };

  const confirmedCount = items.filter((i) => i.status === 'confirmed').length;
  const unclearCount = items.filter((i) => i.status === 'unclear').length;
  const missingCount = items.filter((i) => i.status === 'missing').length;
  const openQuestionsCount = unclearCount + missingCount;
  // Backend-verified contradiction count (0 in offline/demo mode, which detects none).
  const backendContradictionCount = backendApi?.contradictions.length ?? 0;

  const liveMetrics = useMemo(
    () =>
      // Backend metrics are the source of truth when the API supplied them; only the
      // offline fallback (no backend response) recomputes metrics from flattened items.
      backendApi ? toBriefMetrics(backendApi.metrics) : computeBriefMetrics(items, verification),
    [backendApi, items, verification]
  );

  // Read-only overlay over the immutable backend analysis. Accepted reply decisions live in
  // `changeHistory` (persisted with the draft), so this stays consistent across reloads without
  // rewriting the analysis snapshot or introducing a storage migration.
  const acceptedChanges = useMemo(
    () => deriveAcceptedChangesOverlay(backendApi, changeHistory),
    [backendApi, changeHistory]
  );

  // The existing client message: the backend-generated channel message for the active tone when
  // the API supplied one, otherwise the local recap composer. This stays independent of the
  // per-question selection so the normal online flow is never bypassed.
  const clientMessage = useMemo(
    () => resolveClientMessage(backendApi?.messages ?? null, items, messageTone),
    [backendApi, items, messageTone]
  );

  // The selected-questions message, composed only from the client questions the user kept. Empty
  // when nothing is selected, so copy/share of it can be guarded independently of the client
  // message.
  const questionMessage = useMemo(
    () => buildQuestionMessage(selectQuestions(clientQuestions, questionSelections), messageTone),
    [clientQuestions, questionSelections, messageTone]
  );

  // Flip one question's selection. Anything not explicitly `false` counts as selected, so a
  // question that was never toggled deselects on first click and re-selects on the next.
  const handleToggleQuestion = useCallback((id: string) => {
    setQuestionSelections((prev) => ({ ...prev, [id]: prev[id] === false }));
  }, []);

  const handleSelectAllQuestions = useCallback(() => {
    setQuestionSelections(seedQuestionSelections(clientQuestions));
  }, [clientQuestions]);

  const handleClearAllQuestions = useCallback(() => {
    const cleared: Record<string, boolean> = {};
    for (const question of clientQuestions) cleared[question.id] = false;
    setQuestionSelections(cleared);
  }, [clientQuestions]);

  // Deep-link sharing helpers, parameterised by message so the client message (sticky bar) and the
  // selected-questions message (composer) each share their own content. WhatsApp opens a new tab;
  // sms:/mailto: are navigated in place, matching the Round1 behaviour.
  const shareViaWhatsApp = useCallback((message: string) => {
    const url = buildWhatsAppShareUrl(message);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  const shareViaSms = useCallback((message: string) => {
    const url = buildSmsShareUrl(message);
    if (url) window.location.href = url;
  }, []);

  const shareViaEmail = useCallback((message: string) => {
    const url = buildEmailShareUrl(message);
    if (url) window.location.href = url;
  }, []);

  // Backend next-best-action guidance; null when the backend returned none (never invented).
  const guidanceSummary = useMemo(
    () => summarizeGuidance(backendApi?.guidance ?? null),
    [backendApi]
  );

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex flex-col">
      {/* Editorial Forest-Sage Evidence Header */}
      <header
        className="border-b shrink-0 z-30"
        style={{
          backgroundColor: 'var(--bg-evidence)',
          borderColor: 'var(--bg-evidence-elevated)',
        }}
      >
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <BrandMark onDark />
            {/* <p
              className="hidden md:block text-xs truncate border-l pl-4"
              style={{
                borderColor: 'rgba(255,255,255,0.16)',
                color: 'var(--ink-on-evidence-muted)',
              }}
            >
              Turn vague client messages into honest briefs, proven by exact quotes
            </p> */}
          </div>

          <button
            type="button"
            onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
            aria-label={`Switch to ${theme === 'light' ? 'dark' : 'light'} theme`}
            className="p-2 rounded-lg border cursor-pointer transition-colors"
            style={{
              backgroundColor: 'var(--bg-evidence-elevated)',
              borderColor: 'rgba(255,255,255,0.16)',
              color: 'var(--ink-on-evidence)',
            }}
          >
            {theme === 'light' ? (
              <Moon className="w-4 h-4" aria-hidden />
            ) : (
              <Sun className="w-4 h-4" aria-hidden />
            )}
          </button>
        </div>
      </header>

      {/* Main Two-Panel Workspace */}
      <main className="flex-1 lg:min-h-0 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-4 flex flex-col gap-3">
        {/* Mobile Segmented Toggle [Message | Brief] */}
        <div
          role="group"
          aria-label="Mobile view switcher"
          className="flex lg:hidden rounded-xl border p-1 shrink-0"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <button
            type="button"
            onClick={() => setMobilePane('message')}
            aria-pressed={mobilePane === 'message'}
            className="flex-1 text-xs font-semibold py-2 rounded-lg cursor-pointer transition-colors"
            style={{
              backgroundColor: mobilePane === 'message' ? 'var(--bg-surface)' : 'transparent',
              color: mobilePane === 'message' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            }}
          >
            Message
          </button>
          <button
            type="button"
            onClick={() => setMobilePane('brief')}
            aria-pressed={mobilePane === 'brief'}
            className="flex-1 text-xs font-semibold py-2 rounded-lg cursor-pointer transition-colors"
            style={{
              backgroundColor: mobilePane === 'brief' ? 'var(--bg-surface)' : 'transparent',
              color: mobilePane === 'brief' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            }}
          >
            Brief {items.length > 0 ? `(${items.length})` : ''}
          </button>
        </div>

        <div className="flex-1 lg:min-h-0 grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
          {/* LEFT PANE: Unified Input / Annotated Source Client Message */}
          <div
            className={`lg:col-span-5 lg:h-full lg:min-h-0 ${
              mobilePane === 'message' ? 'block' : 'hidden lg:block'
            }`}
          >
            <SourcePane
              mode={paneMode}
              sourceText={sourceText}
              items={items}
              activeItemId={activeItemId}
              hoveredItemId={hoveredItemId}
              errorMsg={errorMsg}
              onChangeText={(text) => {
                setSourceText(text);
                if (errorMsg) setErrorMsg(null);
              }}
              onBuildBrief={handleBuildBrief}
              isBuilding={loadingStage !== 'idle'}
              onSwitchToEdit={() => setPaneMode('input')}
              onSelectItem={handleSelectItem}
              onHoverItem={setHoveredItemId}
            />
          </div>

          {/* RIGHT PANE: Proof Bar + Circular Gauges + Filter Pills + Tabs + Sticky Action Bar */}
          <section
            aria-label="Verified brief workspace"
            className={`lg:col-span-7 lg:h-full lg:min-h-0 flex flex-col gap-3 ${
              mobilePane === 'brief' ? 'flex' : 'hidden lg:flex'
            }`}
          >
            {loadingStage !== 'idle' ? (
              <div
                className="flex-1 rounded-xl border"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                }}
              >
                <LoadingStepper stage={loadingStage} />
              </div>
            ) : paneMode === 'input' || items.length === 0 ? (
              <div
                className="flex-1 rounded-xl border flex flex-col items-center justify-center text-center p-8 gap-4"
                style={{
                  backgroundColor: 'var(--bg-surface)',
                  borderColor: 'var(--border-subtle)',
                  boxShadow: 'var(--shadow-card)',
                }}
              >
                <div
                  className="w-20 h-20 rounded-full border-2 border-dashed flex items-center justify-center"
                  style={{
                    borderColor: 'var(--accent-primary-border)',
                    backgroundColor: 'var(--accent-primary-soft)',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <div className="text-center">
                    <CheckCircle2 className="w-6 h-6 mx-auto mb-0.5" aria-hidden />
                    <span className="text-[10px] font-bold uppercase tracking-[0.16em] block">
                      Verified
                    </span>
                  </div>
                </div>
                <div className="space-y-1.5 max-w-md">
                  <h2
                    className="font-display text-2xl font-semibold"
                    style={{ color: 'var(--ink-primary)' }}
                  >
                    No assumptions. Only what the client wrote.
                  </h2>
                  <p className="text-sm leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    Paste a client message on the left and click <strong>Build my brief</strong> to
                    verify every claim against exact quotes and generate copy-ready questions.
                  </p>
                </div>
              </div>
            ) : (
              <>
                {apiFallback && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="rounded-lg border px-3 py-2 flex items-start gap-2 shrink-0"
                    style={{
                      backgroundColor: 'var(--status-unclear-bg)',
                      borderColor: 'var(--status-unclear-border)',
                      color: 'var(--status-unclear-fg)',
                    }}
                  >
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden />
                    <p className="text-xs leading-relaxed">
                      <strong>Offline fallback.</strong> {apiFallback.message} These results come
                      from the local verifier, not the BriefReady API.
                    </p>
                  </div>
                )}

                {verification && (
                  <TrustBar
                    verification={verification}
                    metrics={liveMetrics}
                    extractorMode={extractorMode}
                    staleAcceptedCount={acceptedChanges.acceptedCount}
                    onFocusItem={handleSelectItem}
                    onReplayCatch={() => setReplayKey((k) => k + 1)}
                  />
                )}

                {guidanceSummary && (
                  <div
                    role="status"
                    aria-live="polite"
                    className="rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 shrink-0"
                    style={{
                      backgroundColor: 'var(--accent-primary-soft)',
                      borderColor: 'var(--accent-primary-border)',
                    }}
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      <Lightbulb
                        className="w-4 h-4 shrink-0 mt-0.5"
                        style={{ color: 'var(--accent-primary)' }}
                        aria-hidden
                      />
                      <div className="min-w-0">
                        <p
                          className="text-xs leading-relaxed"
                          style={{ color: 'var(--ink-primary)' }}
                        >
                          <strong>{guidanceSummary.stageLabel}.</strong>{' '}
                          {guidanceSummary.nextAction}
                        </p>
                        {acceptedChanges.hasAcceptedChanges && (
                          <p
                            className="text-[11px] leading-relaxed mt-0.5"
                            style={{ color: 'var(--ink-muted)' }}
                          >
                            Guidance is from the original analysis and does not include accepted
                            reply changes. Re-analyse for updated next steps.
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span
                        className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        {guidanceSummary.mustAskRemaining} must-ask left
                      </span>
                      {guidanceSummary.readyToSend && (
                        <span
                          className="text-[11px] font-semibold px-2 py-0.5 rounded-full border"
                          style={{
                            color: 'var(--status-confirmed-fg)',
                            backgroundColor: 'var(--status-confirmed-bg)',
                            borderColor: 'var(--status-confirmed-border)',
                          }}
                        >
                          Ready to send
                        </span>
                      )}
                    </div>
                  </div>
                )}

                {/* Filter Pills (All · Confirmed · Unclear · Missing) */}
                <div
                  role="group"
                  aria-label="Filter brief items by verification status"
                  className="flex flex-wrap items-center gap-2 shrink-0"
                >
                  <button
                    type="button"
                    onClick={() => setStatusFilter('all')}
                    aria-pressed={statusFilter === 'all'}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        statusFilter === 'all' ? 'var(--accent-primary)' : 'var(--bg-surface)',
                      borderColor:
                        statusFilter === 'all' ? 'var(--accent-primary)' : 'var(--border-strong)',
                      color: statusFilter === 'all' ? '#FFFFFF' : 'var(--ink-primary)',
                    }}
                  >
                    <Layers className="w-3.5 h-3.5" aria-hidden />
                    All ({items.length})
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatusFilter('confirmed')}
                    aria-pressed={statusFilter === 'confirmed'}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        statusFilter === 'confirmed'
                          ? 'var(--status-confirmed-fg)'
                          : 'var(--status-confirmed-bg)',
                      borderColor: 'var(--status-confirmed-border)',
                      color:
                        statusFilter === 'confirmed' ? '#FFFFFF' : 'var(--status-confirmed-fg)',
                    }}
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden />
                    Confirmed ({confirmedCount})
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatusFilter('unclear')}
                    aria-pressed={statusFilter === 'unclear'}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        statusFilter === 'unclear'
                          ? 'var(--status-unclear-fg)'
                          : 'var(--status-unclear-bg)',
                      borderColor: 'var(--status-unclear-border)',
                      color: statusFilter === 'unclear' ? '#FFFFFF' : 'var(--status-unclear-fg)',
                    }}
                  >
                    <AlertTriangle className="w-3.5 h-3.5" aria-hidden />
                    Unclear ({unclearCount})
                  </button>

                  <button
                    type="button"
                    onClick={() => setStatusFilter('missing')}
                    aria-pressed={statusFilter === 'missing'}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-full border cursor-pointer transition-colors"
                    style={{
                      backgroundColor:
                        statusFilter === 'missing'
                          ? 'var(--status-missing-fg)'
                          : 'var(--status-missing-bg)',
                      borderColor: 'var(--status-missing-border)',
                      color: statusFilter === 'missing' ? '#FFFFFF' : 'var(--status-missing-fg)',
                    }}
                  >
                    <Lock className="w-3.5 h-3.5" aria-hidden />
                    Missing ({missingCount})
                  </button>
                </div>

                {/* Tabbed Workspace Card */}
                <div
                  className="flex-1 lg:min-h-0 flex flex-col rounded-xl border overflow-hidden"
                  style={{
                    backgroundColor: 'var(--bg-surface)',
                    borderColor: 'var(--border-subtle)',
                    boxShadow: 'var(--shadow-card)',
                  }}
                >
                  {/* Tab Bar: Client Questions · Draft Brief · Deliverables Checklist */}
                  <div
                    role="tablist"
                    aria-label="Brief workspace tabs"
                    onKeyDown={handleTabKeyDown}
                    className="flex border-b overflow-x-auto shrink-0"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <button
                      id="tab-questions"
                      role="tab"
                      type="button"
                      aria-selected={activeTab === 'questions'}
                      aria-controls="panel-questions"
                      tabIndex={activeTab === 'questions' ? 0 : -1}
                      onClick={() => setActiveTab('questions')}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap cursor-pointer transition-colors"
                      style={{
                        borderColor:
                          activeTab === 'questions' ? 'var(--accent-primary)' : 'transparent',
                        color:
                          activeTab === 'questions'
                            ? 'var(--accent-primary)'
                            : 'var(--ink-secondary)',
                        backgroundColor:
                          activeTab === 'questions' ? 'var(--bg-surface)' : 'transparent',
                      }}
                    >
                      <HelpCircle className="w-4 h-4" aria-hidden />
                      Client Questions
                      {openQuestionsCount > 0 && (
                        <span
                          className="text-xs px-2 py-0.5 rounded-full font-bold"
                          style={{
                            backgroundColor: 'var(--status-missing-fg)',
                            color: '#FFFFFF',
                          }}
                        >
                          {openQuestionsCount}
                        </span>
                      )}
                    </button>

                    <button
                      id="tab-brief"
                      role="tab"
                      type="button"
                      aria-selected={activeTab === 'brief'}
                      aria-controls="panel-brief"
                      tabIndex={activeTab === 'brief' ? 0 : -1}
                      onClick={() => setActiveTab('brief')}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap cursor-pointer transition-colors"
                      style={{
                        borderColor:
                          activeTab === 'brief' ? 'var(--accent-primary)' : 'transparent',
                        color:
                          activeTab === 'brief' ? 'var(--accent-primary)' : 'var(--ink-secondary)',
                        backgroundColor:
                          activeTab === 'brief' ? 'var(--bg-surface)' : 'transparent',
                      }}
                    >
                      <FileCheck2 className="w-4 h-4" aria-hidden />
                      Draft Brief
                      {backendContradictionCount > 0 && (
                        <span
                          className="text-xs px-2 py-0.5 rounded-full font-bold"
                          style={{
                            backgroundColor: 'var(--status-unclear-fg)',
                            color: '#FFFFFF',
                          }}
                          title={`${backendContradictionCount} backend contradiction(s) detected`}
                        >
                          {backendContradictionCount}
                        </span>
                      )}
                    </button>

                    <button
                      id="tab-deliverables"
                      role="tab"
                      type="button"
                      aria-selected={activeTab === 'deliverables'}
                      aria-controls="panel-deliverables"
                      tabIndex={activeTab === 'deliverables' ? 0 : -1}
                      onClick={() => setActiveTab('deliverables')}
                      className="inline-flex items-center gap-2 px-4 py-2.5 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap cursor-pointer transition-colors"
                      style={{
                        borderColor:
                          activeTab === 'deliverables' ? 'var(--accent-primary)' : 'transparent',
                        color:
                          activeTab === 'deliverables'
                            ? 'var(--accent-primary)'
                            : 'var(--ink-secondary)',
                        backgroundColor:
                          activeTab === 'deliverables' ? 'var(--bg-surface)' : 'transparent',
                      }}
                    >
                      <ClipboardList className="w-4 h-4" aria-hidden />
                      Deliverables Checklist
                    </button>
                  </div>

                  {/* Scrollable Tab Content */}
                  <div
                    id={`panel-${activeTab}`}
                    role="tabpanel"
                    aria-labelledby={`tab-${activeTab}`}
                    className="flex-1 lg:min-h-0 overflow-y-auto p-3.5 sm:p-4"
                  >
                    {activeTab === 'questions' && (
                      <ClientQuestionsTab
                        items={items}
                        questions={backendApi?.questions ?? null}
                        selections={questionSelections}
                        onToggleQuestion={handleToggleQuestion}
                        onSelectAllQuestions={handleSelectAllQuestions}
                        onClearAllQuestions={handleClearAllQuestions}
                        previewText={questionMessage}
                        previewTone={messageTone}
                        onCopyText={handleCopy}
                        onShareWhatsApp={shareViaWhatsApp}
                        onShareSms={shareViaSms}
                        onShareEmail={shareViaEmail}
                        onOpenReplyMerger={() => setReplyModalOpen(true)}
                        copiedKey={copiedKey}
                        analysisStale={acceptedChanges.hasAcceptedChanges}
                        affectedIds={acceptedChanges.affectedQuestionIds}
                      />
                    )}
                    {activeTab === 'brief' && (
                      <DraftBriefTab
                        items={items}
                        briefFields={backendApi?.brief_fields ?? null}
                        analysisOverlay={acceptedChanges}
                        backendContradictions={backendApi?.contradictions ?? null}
                        backendItems={backendApi?.items ?? null}
                        backendQuestions={backendApi?.questions ?? null}
                        contradictionReviews={contradictionReviews}
                        onToggleContradictionReview={handleToggleContradictionReview}
                        onOpenContradictionQuestion={() => setActiveTab('questions')}
                        changeHistory={changeHistory}
                        onOpenReplyMerger={() => setReplyModalOpen(true)}
                        statusFilter={statusFilter}
                        activeItemId={activeItemId}
                        hoveredItemId={hoveredItemId}
                        replayKey={replayKey}
                        onSelectItem={handleSelectItem}
                        onHoverItem={setHoveredItemId}
                        onUpdateItemValue={handleUpdateItemValue}
                        onToggleStatus={handleToggleStatus}
                      />
                    )}
                    {activeTab === 'deliverables' && (
                      <DeliverablesTab
                        items={items}
                        checklist={backendApi?.checklist ?? null}
                        affectedIds={acceptedChanges.affectedChecklistIds}
                        onToggleCheck={handleToggleCheck}
                        onCopyChecklist={(md) => handleCopy(md, 'checklist')}
                        copiedKey={copiedKey}
                      />
                    )}
                  </div>

                  {/* Sticky Bottom Action Bar */}
                  <div
                    className="sticky bottom-0 z-20 px-4 py-2.5 border-t flex flex-wrap items-center justify-between gap-2 shrink-0"
                    style={{
                      backgroundColor: 'var(--bg-subtle)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    {/* On-screen preview of the existing client message so the tone selector,
                        copy and share actions act on something the user can see. Distinct from the
                        selected-questions message in the Client Questions tab. */}
                    <div className="w-full">
                      <div className="flex flex-wrap items-center gap-1.5 mb-1">
                        <span
                          className="text-[10px] font-bold uppercase tracking-[0.1em]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          Client message
                        </span>
                        <span
                          className="text-[10px] font-semibold px-1.5 py-0.5 rounded-full border"
                          style={{
                            color: 'var(--ink-secondary)',
                            backgroundColor: 'var(--bg-surface)',
                            borderColor: 'var(--border-subtle)',
                          }}
                        >
                          {MESSAGE_TONE_LABELS[messageTone]}
                        </span>
                      </div>
                      {acceptedChanges.hasAcceptedChanges && (
                        <p
                          className="text-[10px] leading-relaxed mb-1"
                          style={{ color: 'var(--status-unclear-fg)' }}
                        >
                          This message is from the original analysis; accepted reply changes are not
                          reflected. Re-analyse to regenerate it.
                        </p>
                      )}
                      <div
                        className="rounded-lg border px-2.5 py-2 max-h-28 overflow-y-auto"
                        style={{
                          backgroundColor: 'var(--bg-canvas)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        <pre
                          className="whitespace-pre-wrap break-words text-xs font-sans m-0"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {clientMessage}
                        </pre>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-xs font-semibold" style={{ color: 'var(--ink-secondary)' }}>
                        Tone:
                      </span>
                      <div
                        role="group"
                        aria-label="Client message tone"
                        className="inline-flex rounded-lg p-0.5 border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => setMessageTone('whatsapp')}
                          aria-pressed={messageTone === 'whatsapp'}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors"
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
                          onClick={() => setMessageTone('email')}
                          aria-pressed={messageTone === 'email'}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors"
                          style={{
                            backgroundColor:
                              messageTone === 'email' ? 'var(--accent-primary)' : 'transparent',
                            color: messageTone === 'email' ? '#FFFFFF' : 'var(--ink-secondary)',
                          }}
                        >
                          <Mail className="w-3.5 h-3.5" aria-hidden />
                          Email
                        </button>
                        <button
                          type="button"
                          onClick={() => setMessageTone('sms')}
                          aria-pressed={messageTone === 'sms'}
                          className="inline-flex items-center gap-1.5 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors"
                          style={{
                            backgroundColor:
                              messageTone === 'sms' ? 'var(--accent-primary)' : 'transparent',
                            color: messageTone === 'sms' ? '#FFFFFF' : 'var(--ink-secondary)',
                          }}
                        >
                          <Smartphone className="w-3.5 h-3.5" aria-hidden />
                          SMS
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setReplyModalOpen(true)}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-3 py-1.5 rounded-lg border cursor-pointer transition-colors"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                          color: 'var(--ink-primary)',
                        }}
                      >
                        <Reply className="w-3.5 h-3.5" aria-hidden />
                        Merge reply
                      </button>

                      <div
                        role="group"
                        aria-label="Share client message"
                        className="inline-flex rounded-lg p-0.5 border"
                        style={{
                          backgroundColor: 'var(--bg-surface)',
                          borderColor: 'var(--border-strong)',
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => shareViaWhatsApp(clientMessage)}
                          aria-label="Share client message on WhatsApp"
                          className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors hover:opacity-80"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <MessageSquare className="w-3.5 h-3.5" aria-hidden />
                          WhatsApp
                        </button>
                        <button
                          type="button"
                          onClick={() => shareViaSms(clientMessage)}
                          aria-label="Share client message by SMS"
                          className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors hover:opacity-80"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <Smartphone className="w-3.5 h-3.5" aria-hidden />
                          SMS
                        </button>
                        <button
                          type="button"
                          onClick={() => shareViaEmail(clientMessage)}
                          aria-label="Share client message by email"
                          className="inline-flex items-center gap-1 text-xs font-semibold px-2.5 py-1 rounded-md cursor-pointer transition-colors hover:opacity-80"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          <Mail className="w-3.5 h-3.5" aria-hidden />
                          Email
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => handleCopy(clientMessage, 'sticky-client-msg')}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-lg text-white cursor-pointer transition-colors"
                        style={{
                          backgroundColor:
                            copiedKey === 'sticky-client-msg'
                              ? 'var(--status-confirmed-fg)'
                              : 'var(--accent-primary)',
                        }}
                      >
                        {copiedKey === 'sticky-client-msg' ? (
                          <>
                            <Check className="w-3.5 h-3.5" aria-hidden />
                            Copied{' '}
                            {messageTone === 'whatsapp'
                              ? 'WhatsApp'
                              : messageTone === 'sms'
                                ? 'SMS'
                                : 'Email'}{' '}
                            message
                          </>
                        ) : (
                          <>
                            <Copy className="w-3.5 h-3.5" aria-hidden />
                            Copy client message
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </section>
        </div>
      </main>

      {/* Compact Footer Disclaimer */}
      <footer
        className="border-t py-2.5 px-4 sm:px-6 text-[11px] shrink-0"
        style={{
          borderColor: 'var(--border-subtle)',
          color: 'var(--ink-muted)',
          backgroundColor: 'var(--bg-surface)',
        }}
      >
        <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-1 text-center sm:text-left">
          <span>AI-assisted. Review before sending to your client.</span>
          <span>Nothing is stored on a server. Drafts live only in your browser.</span>
        </div>
      </footer>

      <ReplyMergerModal
        isOpen={replyModalOpen}
        items={items}
        questions={backendApi?.questions ?? []}
        onClose={() => setReplyModalOpen(false)}
        onAcceptProposal={handleAcceptReplyProposal}
        onRejectProposal={handleRejectReplyProposal}
        onProposalsVerified={handleProposalsVerified}
      />

      {toastMsg && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-14 right-5 z-50 inline-flex items-center gap-2 text-xs font-semibold px-4 py-2.5 rounded-xl border"
          style={{
            backgroundColor: 'var(--bg-evidence)',
            color: 'var(--ink-on-evidence)',
            borderColor: 'var(--border-strong)',
            boxShadow: 'var(--shadow-elevated)',
          }}
        >
          <CheckCircle2 className="w-4 h-4" style={{ color: '#5ED09E' }} aria-hidden />
          <span>{toastMsg}</span>
        </div>
      )}
    </div>
  );
}

export default App;
