import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  FileCheck2,
  HelpCircle,
  Layers,
  Lock,
  Mail,
  MessageSquare,
  Moon,
  Reply,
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
import { ExtractionError, extractBrief } from './engine/extractor';
import { computeBriefMetrics } from './engine/verifier';
import type {
  BriefItem,
  BriefStatus,
  ContradictionItem,
  LoadingStage,
  MessageTone,
  ReplyUpdateProposal,
  VerificationSummary,
} from './types/brief';
import { draftClientMessage } from './utils/messageFormatter';
import { clearDraft, loadDraft, saveDraft } from './utils/storage';

type WorkspaceTab = 'questions' | 'brief' | 'deliverables';
type MobilePane = 'message' | 'brief';

const WORKSPACE_TABS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: 'questions', label: 'Client Questions' },
  { id: 'brief', label: 'Draft Brief' },
  { id: 'deliverables', label: 'Deliverables Checklist' },
];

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
  const [extractorMode, setExtractorMode] = useState<'backend-api' | 'mock-sample' | 'heuristic'>(
    initialSaved?.extractorMode ?? 'heuristic'
  );

  const [loadingStage, setLoadingStage] = useState<LoadingStage>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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
        updatedAt: Date.now(),
      });
    } else if (!sourceText.trim()) {
      clearDraft();
    }
  }, [paneMode, sourceText, items, verification, contradictions, extractorMode]);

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
      setErrorMsg(null);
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

  const handleSelectItem = (itemId: string) => {
    setActiveItemId(itemId);
    setActiveTab('brief');
  };

  const handleAcceptReplyProposal = (proposal: ReplyUpdateProposal) => {
    const nextStatus: BriefStatus =
      proposal.proposed_label === 'Confirmed' ? 'confirmed' : 'unclear';
    setItems((prev) =>
      prev.map((item) =>
        item.id === proposal.item_id
          ? {
              ...item,
              value: proposal.proposed_text,
              status: nextStatus,
              reply_quote: proposal.reply_quote,
              edited_by_user: true,
            }
          : item
      )
    );
    showToast('Brief updated from verified reply');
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

  const liveMetrics = useMemo(
    () => computeBriefMetrics(items, verification),
    [items, verification]
  );

  const draftedMessage = useMemo(
    () => draftClientMessage(items, messageTone),
    [items, messageTone]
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
            <p
              className="hidden md:block text-xs truncate border-l pl-4"
              style={{
                borderColor: 'rgba(255,255,255,0.16)',
                color: 'var(--ink-on-evidence-muted)',
              }}
            >
              Turn vague client messages into honest briefs, proven by exact quotes
            </p>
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
                {verification && (
                  <TrustBar
                    verification={verification}
                    metrics={liveMetrics}
                    extractorMode={extractorMode}
                    onFocusItem={handleSelectItem}
                    onReplayCatch={() => setReplayKey((k) => k + 1)}
                  />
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
                        onCopyText={handleCopy}
                        onOpenReplyMerger={() => setReplyModalOpen(true)}
                        copiedKey={copiedKey}
                      />
                    )}
                    {activeTab === 'brief' && (
                      <DraftBriefTab
                        items={items}
                        contradictions={contradictions}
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

                      <button
                        type="button"
                        onClick={() => handleCopy(draftedMessage, 'sticky-client-msg')}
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
                            Copied {messageTone === 'whatsapp' ? 'WhatsApp' : 'Email'} message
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
        onClose={() => setReplyModalOpen(false)}
        onAcceptProposal={handleAcceptReplyProposal}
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
