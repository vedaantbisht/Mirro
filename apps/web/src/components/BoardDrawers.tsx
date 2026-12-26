import { useEffect, useState, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  X,
  Sparkles,
  GitBranch,
  FileText,
  Check,
  Loader2,
  RotateCcw,
  Plus,
  Copy,
  Link2,
  Send,
  CheckCircle2,
  AlertCircle,
  Clock,
} from 'lucide-react';
import type { BoardComment, BoardObject, BoardRole, ClusterResult, DiagramResult, SummaryResult } from '@mirro/shared';
import { api, type AiJobItem, type BoardCollaborator, type SnapshotItem } from '../lib/api';
import { useAppStore } from '../stores/appStore';
import type { AiUndoCommand } from '../collaboration/aiUndo';

interface DrawerProps {
  mode: 'ai' | 'comments' | 'history' | 'share' | null;
  boardId: string;
  token: string;
  role: BoardRole;
  members: BoardCollaborator[];
  objects: BoardObject[];
  comments: BoardComment[];
  selectedIds: string[];
  focusedCommentObjectId: string | null;
  initialAiTab?: 'cluster' | 'diagram' | 'summary';
  onClose: () => void;
  onUndoLast: () => void;
  onRegisterAiUndo: (command: AiUndoCommand) => Promise<boolean>;
  onDiagramApplied: (createdIds: string[]) => void;
}

export function BoardDrawers({
  mode,
  boardId,
  token,
  role,
  members,
  objects,
  comments,
  selectedIds,
  focusedCommentObjectId,
  initialAiTab,
  onClose,
  onRegisterAiUndo,
  onDiagramApplied,
}: DrawerProps) {
  const pushToast = useAppStore((s) => s.pushToast);
  const canEdit = role === 'OWNER' || role === 'EDITOR';
  const canComment = role !== 'VIEWER';
  const canManage = role === 'OWNER';

  // AI State
  const [aiTab, setAiTab] = useState<'cluster' | 'diagram' | 'summary'>(initialAiTab ?? 'cluster');
  const [diagramPrompt, setDiagramPrompt] = useState('');
  const [aiJobs, setAiJobs] = useState<AiJobItem[]>([]);
  const [pollingJobIds, setPollingJobIds] = useState<Set<string>>(new Set());
  const [aiPollingError, setAiPollingError] = useState<string | null>(null);
  const [submittingAi, setSubmittingAi] = useState(false);
  const [applyingJobIds, setApplyingJobIds] = useState<Set<string>>(new Set());
  const announcedJobsRef = useRef(new Set<string>());

  // Comments State
  const [commentText, setCommentText] = useState('');
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [targetObjId, setTargetObjId] = useState<string | null>(focusedCommentObjectId);
  const [mentionedUserIds, setMentionedUserIds] = useState<string[]>([]);
  const commentRequestRef = useRef<{ fingerprint: string; key: string } | null>(null);

  // History State
  const [snapshots, setSnapshots] = useState<SnapshotItem[]>([]);
  const [snapLabel, setSnapLabel] = useState('');
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Share State
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<BoardRole>('EDITOR');
  const [generatedLink, setGeneratedLink] = useState<string | null>(null);

  useEffect(() => {
    if (initialAiTab) setAiTab(initialAiTab);
  }, [initialAiTab]);

  useEffect(() => {
    setTargetObjId(focusedCommentObjectId);
  }, [focusedCommentObjectId]);

  const loadAiJobs = useCallback(async () => {
    try {
      const res = await api.listAiJobs(token, boardId);
      setAiJobs(res.jobs);
      setAiPollingError(null);
    } catch (err) {
      setAiPollingError(`Unable to refresh AI job status: ${(err as Error).message}`);
    }
  }, [token, boardId]);

  const loadSnapshots = useCallback(async () => {
    setLoadingHistory(true);
    try {
      const res = await api.listSnapshots(token, boardId);
      setSnapshots(res.snapshots);
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setLoadingHistory(false);
    }
  }, [token, boardId, pushToast]);

  useEffect(() => {
    if (mode === 'ai') {
      void loadAiJobs();
      const interval = setInterval(() => void loadAiJobs(), 5000);
      return () => clearInterval(interval);
    }
    if (mode === 'history') loadSnapshots();
  }, [mode, loadAiJobs, loadSnapshots]);

  const activeJobIds = [
    ...new Set([
      ...pollingJobIds,
      ...aiJobs.filter((job) => job.status === 'queued' || job.status === 'processing').map((job) => job.id),
    ]),
  ];

  useEffect(() => {
    if (mode !== 'ai' || activeJobIds.length === 0) return;
    let cancelled = false;
    const poll = async () => {
      let failed = false;
      await Promise.all(activeJobIds.map(async (jobId) => {
        try {
          const res = await api.getAiJob(token, boardId, jobId);
          if (cancelled) return;
          setAiJobs((prev) => {
            const exists = prev.some((j) => j.id === res.job.id);
            return exists ? prev.map((j) => (j.id === res.job.id ? res.job : j)) : [res.job, ...prev];
          });
          if (res.job.status === 'completed' || res.job.status === 'failed') {
            setPollingJobIds((current) => {
              const next = new Set(current);
              next.delete(jobId);
              return next;
            });
            if (!announcedJobsRef.current.has(jobId)) {
              announcedJobsRef.current.add(jobId);
              if (res.job.status === 'completed') {
                pushToast(`AI ${res.job.kind} finished`, 'success');
              } else {
                pushToast(res.job.error || 'AI job failed', 'error');
              }
            }
          }
        } catch {
          failed = true;
        }
      }));
      if (!cancelled) {
        setAiPollingError(
          failed ? 'Unable to refresh one or more AI jobs. Retrying automatically…' : null
        );
      }
    };
    void poll();
    const interval = setInterval(() => void poll(), 900);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [mode, activeJobIds.join(','), token, boardId, pushToast]);

  const queueJobPolling = (jobId: string) => {
    setPollingJobIds((current) => new Set(current).add(jobId));
    setAiPollingError(null);
  };

  const handleCluster = async () => {
    const ids =
      selectedIds.length >= 2
        ? selectedIds
        : objects.filter((o) => o.type === 'sticky').map((o) => o.id);
    if (ids.length < 2) {
      pushToast('Add or select at least 2 sticky notes to cluster', 'error');
      return;
    }
    setSubmittingAi(true);
    try {
      const res = await api.triggerCluster(token, boardId, ids);
      queueJobPolling(res.jobId);
      await loadAiJobs();
      pushToast('AI clustering queued…', 'info');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setSubmittingAi(false);
    }
  };

  const handleDiagram = async () => {
    if (diagramPrompt.trim().length < 3) {
      pushToast('Describe the diagram you want to generate', 'error');
      return;
    }
    setSubmittingAi(true);
    try {
      const res = await api.triggerDiagram(token, boardId, diagramPrompt.trim());
      queueJobPolling(res.jobId);
      await loadAiJobs();
      setDiagramPrompt('');
      pushToast('AI diagram generation queued…', 'info');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setSubmittingAi(false);
    }
  };

  const handleSummary = async () => {
    setSubmittingAi(true);
    try {
      const res = await api.triggerSummary(token, boardId);
      queueJobPolling(res.jobId);
      await loadAiJobs();
      pushToast('AI summary queued…', 'info');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setSubmittingAi(false);
    }
  };

  const handleApplyJob = async (jobId: string) => {
    if (applyingJobIds.has(jobId)) return;
    setApplyingJobIds((current) => new Set(current).add(jobId));
    try {
      const result = await api.applyAiJob(token, boardId, jobId);
      setAiJobs((jobs) => jobs.map((job) => (job.id === jobId ? { ...job, applied: true } : job)));
      if (result.kind === 'diagram' && result.createdIds?.length) {
        onDiagramApplied(result.createdIds);
      }
      const undoReady = result.undo
        ? await onRegisterAiUndo({ id: jobId, ...result.undo })
        : false;
      await loadAiJobs();
      pushToast(
        undoReady
          ? 'Applied to board! Undo is available with Ctrl+Z; a safety checkpoint is in History.'
          : 'Applied to board! A safety checkpoint was saved in History.',
        undoReady || !result.undo ? 'success' : 'info'
      );
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setApplyingJobIds((current) => {
        const next = new Set(current);
        next.delete(jobId);
        return next;
      });
    }
  };

  const handlePostComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentText.trim()) return;
    try {
      const body = {
        text: commentText.trim(),
        objectId: replyToId ? null : targetObjId,
        parentId: replyToId,
        mentionedUserIds: members
          .filter((member) => mentionedUserIds.includes(member.id) && commentText.includes(`@${member.name}`))
          .map((member) => member.id),
      };
      const fingerprint = JSON.stringify(body);
      let request = commentRequestRef.current;
      if (!request || request.fingerprint !== fingerprint) {
        request = { fingerprint, key: crypto.randomUUID() };
        commentRequestRef.current = request;
      }
      await api.postComment(token, boardId, body, request.key);
      commentRequestRef.current = null;
      setCommentText('');
      setReplyToId(null);
      setMentionedUserIds([]);
      pushToast('Comment posted', 'success');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const handleCreateSnapshot = async () => {
    try {
      await api.createSnapshot(token, boardId, snapLabel.trim() || undefined);
      setSnapLabel('');
      await loadSnapshots();
      pushToast('Checkpoint saved', 'success');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const handleRestoreSnapshot = async (snapId: string) => {
    try {
      const res = await api.restoreSnapshot(token, boardId, snapId);
      await loadSnapshots();
      pushToast(
        `Restored (${res.diff.added} added, ${res.diff.updated} updated, ${res.diff.removed} removed)`,
        'success'
      );
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const handleGenerateShare = async (shareRole: BoardRole) => {
    try {
      const res = await api.createShareLink(token, boardId, shareRole);
      const url = `${window.location.origin}${res.path}`;
      setGeneratedLink(url);
      await navigator.clipboard?.writeText(url).catch(() => undefined);
      pushToast(`${shareRole} link copied to clipboard`, 'success');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const handleInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    try {
      const res = await api.inviteMember(token, boardId, inviteEmail.trim(), inviteRole);
      if (res.invitedByLink && res.shareToken) {
        const url = `${window.location.origin}/board/${encodeURIComponent(boardId)}?token=${encodeURIComponent(res.shareToken)}`;
        setGeneratedLink(url);
        pushToast('User not signed up yet — invite link generated!', 'info');
      } else {
        pushToast(`Added ${inviteEmail} as ${inviteRole}`, 'success');
      }
      setInviteEmail('');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const rootComments = comments.filter((c) => !c.parentId);
  const mentionMatch = commentText.match(/(?:^|\s)@([^\s@]*)$/);
  const mentionSuggestions = mentionMatch
    ? members.filter(
        (member) =>
          !mentionedUserIds.includes(member.id) &&
          member.name.toLowerCase().includes(mentionMatch[1].toLowerCase())
      )
    : [];
  const selectMention = (member: BoardCollaborator) => {
    setCommentText((current) => current.replace(/@[^@\s]*$/, `@${member.name} `));
    setMentionedUserIds((current) => [...current, member.id]);
  };
  const repliesByParent = new Map<string, BoardComment[]>();
  for (const c of comments) {
    if (c.parentId) {
      if (!repliesByParent.has(c.parentId)) repliesByParent.set(c.parentId, []);
      repliesByParent.get(c.parentId)!.push(c);
    }
  }

  return (
    <AnimatePresence>
      {mode && (
        <motion.aside
          initial={{ x: 380, opacity: 0.4 }}
          animate={{ x: 0, opacity: 1 }}
          exit={{ x: 380, opacity: 0 }}
          transition={{ type: 'spring', damping: 28, stiffness: 320 }}
          className="fixed top-16 right-4 bottom-20 z-40 flex w-[360px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-2xl border-2 border-[#171614] bg-[#FCF9F3] shadow-[6px_6px_0_#171614]"
        >
          {/* Drawer header */}
          <div className="flex items-center justify-between border-b-2 border-[#171614]/12 bg-[#EFE9DD]/70 px-4 py-3">
            <h2 className="font-display text-lg font-bold tracking-tight capitalize">
              {mode === 'ai'
                ? 'AI Studio'
                : mode === 'comments'
                  ? `Comments (${rootComments.length})`
                  : mode === 'history'
                    ? 'Version History'
                    : 'Share & Permissions'}
            </h2>
            <button
              onClick={onClose}
              className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-[#171614]/10"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Drawer content */}
          <div className="flex-1 overflow-y-auto p-4">
            {/* ---------------- AI STUDIO ---------------- */}
            {mode === 'ai' && (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-1 rounded-xl border border-[#171614]/15 bg-[#EFE9DD] p-1">
                  {(
                    [
                      { id: 'cluster', label: 'Cluster', icon: Sparkles },
                      { id: 'diagram', label: 'Diagram', icon: GitBranch },
                      { id: 'summary', label: 'Summary', icon: FileText },
                    ] as const
                  ).map((t) => {
                    const Icon = t.icon;
                    return (
                      <button
                        key={t.id}
                        onClick={() => setAiTab(t.id)}
                        className={`flex items-center justify-center gap-1 rounded-lg px-2 py-1.5 text-xs font-bold transition ${
                          aiTab === t.id
                            ? 'bg-[#171614] text-[#C8F135]'
                            : 'text-[#171614] hover:bg-[#FCF9F3]/70'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        {t.label}
                      </button>
                    );
                  })}
                </div>

                {aiTab === 'cluster' && (
                  <div className="rounded-xl border border-[#171614]/15 bg-[#F7F3EB] p-3.5">
                    <p className="text-xs leading-relaxed text-[#59554C]">
                      {selectedIds.length >= 2
                        ? `Ready to cluster ${selectedIds.length} selected objects into labeled theme frames. Original notes stay intact.`
                        : `Select 2+ sticky notes on the canvas, or run on all ${
                            objects.filter((o) => o.type === 'sticky').length
                          } sticky notes.`}
                    </p>
                    <button
                      disabled={!canEdit || submittingAi}
                      onClick={handleCluster}
                      className="studio-btn-accent mt-3 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold disabled:opacity-40"
                    >
                      {submittingAi ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                      Propose Clusters
                    </button>
                  </div>
                )}

                {aiTab === 'diagram' && (
                  <div className="rounded-xl border border-[#171614]/15 bg-[#F7F3EB] p-3.5">
                    <textarea
                      rows={3}
                      value={diagramPrompt}
                      onChange={(e) => setDiagramPrompt(e.target.value)}
                      placeholder="e.g. User signs up -> verifies email -> creates board -> invites team"
                      className="w-full rounded-lg border border-[#171614]/20 bg-[#FCF9F3] p-2.5 text-sm outline-none focus:border-[#2557FF]"
                    />
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {['Auth flow', 'Order checkout', 'Idea -> Design -> Build -> Ship'].map((ex) => (
                        <button
                          key={ex}
                          onClick={() => setDiagramPrompt(ex)}
                          className="rounded-full border border-[#171614]/15 bg-[#FCF9F3] px-2.5 py-0.5 text-[10px] font-semibold hover:bg-[#C8F135]"
                        >
                          {ex}
                        </button>
                      ))}
                    </div>
                    <button
                      disabled={!canEdit || submittingAi}
                      onClick={handleDiagram}
                      className="studio-btn-primary mt-3 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold disabled:opacity-40"
                    >
                      {submittingAi ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitBranch className="h-4 w-4" />}
                      Generate Diagram
                    </button>
                  </div>
                )}

                {aiTab === 'summary' && (
                  <div className="rounded-xl border border-[#171614]/15 bg-[#F7F3EB] p-3.5">
                    <p className="text-xs leading-relaxed text-[#59554C]">
                      Generates a strictly grounded summary, decisions, action items, and open questions from actual board text — never inventing assignees or deadlines.
                    </p>
                    <button
                      disabled={submittingAi}
                      onClick={handleSummary}
                      className="studio-btn-primary mt-3 flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-bold disabled:opacity-40"
                    >
                      {submittingAi ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                      Summarize Board
                    </button>
                  </div>
                )}

                {/* Jobs History */}
                <div className="space-y-3 pt-1">
                  <div className="font-mono-tech text-[10px] font-semibold tracking-widest text-[#59554C] uppercase">
                    Recent AI Jobs
                  </div>
                  {aiPollingError && (
                    <p role="status" className="rounded-lg bg-[#FF5D47]/10 px-2.5 py-2 text-xs text-[#8F281B]">
                      {aiPollingError}
                    </p>
                  )}
                  {aiJobs.length === 0 && (
                    <p className="py-4 text-center text-xs text-[#59554C]">
                      No AI jobs yet. Run one above to see live worker status.
                    </p>
                  )}
                  {aiJobs.map((job) => (
                    <div
                      key={job.id}
                      className="rounded-xl border-2 border-[#171614]/15 bg-[#FCF9F3] p-3 shadow-sm"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono-tech text-[11px] font-bold uppercase">
                          {job.kind}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            job.status === 'completed'
                              ? 'bg-[#C8F135] text-[#171614]'
                              : job.status === 'failed'
                                ? 'bg-[#FF5D47] text-[#FCF9F3]'
                                : 'bg-[#A9C4FF] text-[#171614]'
                          }`}
                        >
                          {job.status === 'queued' || job.status === 'processing' ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : job.status === 'completed' ? (
                            <CheckCircle2 className="h-2.5 w-2.5" />
                          ) : (
                            <AlertCircle className="h-2.5 w-2.5" />
                          )}
                          {job.status}
                        </span>
                      </div>

                      {job.status === 'queued' && (
                        <p className="mt-2 text-xs text-[#59554C]">Waiting for an AI worker…</p>
                      )}
                      {job.status === 'processing' && (
                        <p className="mt-2 text-xs text-[#59554C]">Generating results…</p>
                      )}
                      {job.status === 'failed' && (
                        <p className="mt-2 text-xs text-[#FF5D47]">
                          {job.error || 'The AI job failed without a reported reason.'}
                        </p>
                      )}

                      {job.status === 'completed' && job.result && job.kind === 'cluster' && (
                        <div className="mt-2.5 space-y-1.5">
                          {(job.result as unknown as ClusterResult).clusters.map((c, idx) => (
                            <div
                              key={idx}
                              className="flex items-center justify-between rounded-lg border border-[#171614]/12 px-2.5 py-1.5 text-xs"
                              style={{ backgroundColor: c.color }}
                            >
                              <span className="font-bold">{c.label}</span>
                              <span className="font-mono-tech text-[10px] font-semibold">
                                {c.objectIds.length} notes
                              </span>
                            </div>
                          ))}
                          {canEdit && (
                            <button
                              disabled={job.applied || applyingJobIds.has(job.id)}
                              onClick={() => handleApplyJob(job.id)}
                              className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#171614] bg-[#171614] py-1.5 text-xs font-bold text-[#C8F135] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              {job.applied ? 'Clusters Applied' : applyingJobIds.has(job.id) ? 'Applying…' : 'Accept & Arrange'}
                            </button>
                          )}
                        </div>
                      )}

                      {job.status === 'completed' && job.result && job.kind === 'diagram' && (
                        <div className="mt-2.5 space-y-2">
                          <p className="text-xs font-bold">
                            {(job.result as unknown as DiagramResult).title}
                          </p>
                          <p className="font-mono-tech text-[10px] text-[#59554C]">
                            {(job.result as unknown as DiagramResult).nodes.length} nodes ·{' '}
                            {(job.result as unknown as DiagramResult).edges.length} edges
                          </p>
                          {canEdit && (
                            <button
                              disabled={job.applied || applyingJobIds.has(job.id)}
                              onClick={() => handleApplyJob(job.id)}
                              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-[#171614] bg-[#171614] py-1.5 text-xs font-bold text-[#C8F135] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                              <Check className="h-3.5 w-3.5" />
                              {applyingJobIds.has(job.id) ? 'Applying…' : job.applied ? 'Diagram Applied' : 'Insert onto Board'}
                            </button>
                          )}
                        </div>
                      )}

                      {job.status === 'completed' && job.result && job.kind === 'summary' && (
                        <div className="mt-2.5 space-y-2 text-xs">
                          <p className="leading-relaxed text-[#171614]">
                            {(job.result as unknown as SummaryResult).summary}
                          </p>
                          {(
                            [
                              ['Key Decisions', (job.result as unknown as SummaryResult).keyDecisions, '#7CE8C4'],
                              ['Action Items', (job.result as unknown as SummaryResult).actionItems, '#C8F135'],
                              ['Open Questions', (job.result as unknown as SummaryResult).openQuestions, '#FFB578'],
                            ] as const
                          ).map(([heading, items, color]) =>
                            items.length > 0 ? (
                              <div key={heading} className="rounded-lg border border-[#171614]/12 p-2" style={{ backgroundColor: `${color}55` }}>
                                <div className="font-mono-tech mb-1 text-[10px] font-bold uppercase">
                                  {heading}
                                </div>
                                <ul className="list-disc space-y-0.5 pl-4">
                                  {items.map((line, i) => (
                                    <li key={i}>{line}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : null
                          )}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* ---------------- COMMENTS ---------------- */}
            {mode === 'comments' && (
              <div className="space-y-3">
                {targetObjId && (
                  <div className="flex items-center justify-between rounded-lg bg-[#FFE66D]/55 px-3 py-1.5 text-xs font-semibold">
                    <span>Pinned to selected object</span>
                    <button onClick={() => setTargetObjId(null)} className="underline">
                      Clear
                    </button>
                  </div>
                )}

                {rootComments.length === 0 ? (
                  <p className="py-8 text-center text-xs text-[#59554C]">
                    No comments yet. Start a thread about this board or click any sticky note to pin a note.
                  </p>
                ) : (
                  rootComments.map((c) => {
                    const replies = repliesByParent.get(c.id) ?? [];
                    return (
                      <div
                        key={c.id}
                        className={`rounded-xl border border-[#171614]/15 p-3 ${
                          c.resolved ? 'bg-[#EFE9DD]/50 opacity-65' : 'bg-[#FCF9F3]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span
                              className="inline-flex h-6 w-6 items-center justify-center rounded-full text-[10px] font-bold text-[#FCF9F3]"
                              style={{ backgroundColor: c.authorColor }}
                            >
                              {c.authorName.slice(0, 2).toUpperCase()}
                            </span>
                            <div>
                              <div className="text-xs font-bold">{c.authorName}</div>
                              <div className="font-mono-tech text-[9px] text-[#59554C]">
                                {new Date(c.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                              </div>
                            </div>
                          </div>
                          {canComment && (
                            <button
                              onClick={() => api.resolveComment(token, boardId, c.id, !c.resolved)}
                              className="rounded-md px-1.5 py-0.5 text-[10px] font-bold text-[#59554C] hover:bg-[#171614]/10"
                            >
                              {c.resolved ? 'Reopen' : 'Resolve'}
                            </button>
                          )}
                        </div>
                        <p className="mt-2 text-xs leading-relaxed text-[#171614]">{c.text}</p>
                        {c.objectId && (
                          <span className="font-mono-tech mt-1.5 inline-block rounded bg-[#EFE9DD] px-1.5 py-0.5 text-[9px] font-semibold text-[#59554C]">
                            pinned object
                          </span>
                        )}

                        {replies.length > 0 && (
                          <div className="mt-2.5 space-y-1.5 border-l-2 border-[#171614]/15 pl-2.5">
                            {replies.map((r) => (
                              <div key={r.id} className="text-xs">
                                <span className="font-bold">{r.authorName}: </span>
                                <span className="text-[#171614]/85">{r.text}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {canComment && (
                          <button
                            onClick={() => setReplyToId(c.id)}
                            className="mt-2 text-[10px] font-bold text-[#2557FF] hover:underline"
                          >
                            Reply
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {/* ---------------- HISTORY ---------------- */}
            {mode === 'history' && (
              <div className="space-y-3">
                {canEdit && (
                  <div className="flex gap-2">
                    <input
                      value={snapLabel}
                      onChange={(e) => setSnapLabel(e.target.value)}
                      placeholder="Checkpoint label…"
                      className="flex-1 rounded-xl border border-[#171614]/20 bg-[#FCF9F3] px-3 py-2 text-xs outline-none focus:border-[#2557FF]"
                    />
                    <button
                      onClick={handleCreateSnapshot}
                      className="studio-btn-accent flex items-center gap-1 rounded-xl px-3 py-2 text-xs font-bold"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Save
                    </button>
                  </div>
                )}

                {loadingHistory ? (
                  <div className="flex justify-center py-8">
                    <Loader2 className="h-5 w-5 animate-spin text-[#59554C]" />
                  </div>
                ) : snapshots.length === 0 ? (
                  <p className="py-8 text-center text-xs text-[#59554C]">No saved checkpoints yet.</p>
                ) : (
                  snapshots.map((snap) => (
                    <div
                      key={snap.id}
                      className="rounded-xl border border-[#171614]/15 bg-[#FCF9F3] p-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-bold">{snap.label}</div>
                          <div className="font-mono-tech mt-0.5 flex items-center gap-1 text-[10px] text-[#59554C]">
                            <Clock className="h-3 w-3" />
                            {new Date(snap.createdAt).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                            })}{' '}
                            · {snap.objectCount} objs
                          </div>
                        </div>
                        {canManage && (
                          <button
                            onClick={() => handleRestoreSnapshot(snap.id)}
                            className="flex items-center gap-1 rounded-lg border border-[#171614] bg-[#EFE9DD] px-2 py-1 text-[10px] font-bold hover:bg-[#C8F135]"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Restore
                          </button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {/* ---------------- SHARE ---------------- */}
            {mode === 'share' && (
              <div className="space-y-4">
                <div>
                  <p className="font-mono-tech mb-2 text-[10px] font-semibold tracking-widest text-[#59554C] uppercase">
                    Your Role
                  </p>
                  <span className="inline-block rounded-full border border-[#171614] bg-[#C8F135] px-3 py-1 text-xs font-bold">
                    {role}
                  </span>
                </div>

                {canManage ? (
                  <>
                    <form onSubmit={handleInvite} className="space-y-2 rounded-xl border border-[#171614]/15 bg-[#F7F3EB] p-3">
                      <p className="text-xs font-bold">Invite collaborator by email</p>
                      <input
                        type="email"
                        value={inviteEmail}
                        onChange={(e) => setInviteEmail(e.target.value)}
                        placeholder="teammate@studio.com"
                        className="w-full rounded-lg border border-[#171614]/20 bg-[#FCF9F3] px-3 py-2 text-xs outline-none focus:border-[#2557FF]"
                      />
                      <div className="flex gap-2">
                        <select
                          value={inviteRole}
                          onChange={(e) => setInviteRole(e.target.value as BoardRole)}
                          className="rounded-lg border border-[#171614]/20 bg-[#FCF9F3] px-2.5 py-1.5 text-xs font-semibold outline-none"
                        >
                          <option value="EDITOR">EDITOR</option>
                          <option value="COMMENTER">COMMENTER</option>
                          <option value="VIEWER">VIEWER</option>
                        </select>
                        <button type="submit" className="studio-btn-primary flex-1 rounded-lg px-3 py-1.5 text-xs font-bold">
                          Grant Access
                        </button>
                      </div>
                    </form>

                    <div className="space-y-2">
                      <p className="font-mono-tech text-[10px] font-semibold tracking-widest text-[#59554C] uppercase">
                        Instant Share Links (RBAC Enforced)
                      </p>
                      {(['EDITOR', 'COMMENTER', 'VIEWER'] as const).map((r) => (
                        <button
                          key={r}
                          onClick={() => handleGenerateShare(r)}
                          className="flex w-full items-center justify-between rounded-xl border border-[#171614]/20 bg-[#FCF9F3] px-3 py-2.5 text-xs font-bold transition hover:bg-[#EFE9DD]"
                        >
                          <span className="flex items-center gap-2">
                            <Link2 className="h-3.5 w-3.5 text-[#2557FF]" />
                            Create {r} link
                          </span>
                          <Copy className="h-3.5 w-3.5 text-[#59554C]" />
                        </button>
                      ))}
                    </div>

                    {generatedLink && (
                      <div className="rounded-xl border-2 border-[#171614] bg-[#C8F135]/40 p-3">
                        <div className="mb-1 text-[10px] font-bold uppercase">Latest Share Link</div>
                        <input
                          readOnly
                          value={generatedLink}
                          onFocus={(e) => e.currentTarget.select()}
                          className="font-mono-tech w-full rounded bg-[#FCF9F3] px-2 py-1 text-[10px] border border-[#171614]/20"
                        />
                      </div>
                    )}
                  </>
                ) : (
                  <p className="text-xs leading-relaxed text-[#59554C]">
                    Only board owners can manage collaborators or create share links.
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Comment composer pinned to bottom */}
          {mode === 'comments' && canComment && (
            <form onSubmit={handlePostComment} className="border-t-2 border-[#171614]/12 bg-[#EFE9DD]/60 p-3">
              {mentionSuggestions.length > 0 && (
                <div className="mb-2 max-h-32 overflow-y-auto rounded-xl border border-[#171614]/15 bg-[#FCF9F3] p-1 shadow-md">
                  {mentionSuggestions.map((member) => (
                    <button
                      key={member.id}
                      type="button"
                      onClick={() => selectMention(member)}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-[#EFE9DD]"
                    >
                      <span
                        className="flex h-5 w-5 items-center justify-center rounded-full text-[9px] font-bold text-white"
                        style={{ backgroundColor: member.color }}
                      >
                        {member.name.slice(0, 1).toUpperCase()}
                      </span>
                      <span className="font-semibold">{member.name}</span>
                      <span className="ml-auto text-[9px] text-[#59554C]">{member.role.toLowerCase()}</span>
                    </button>
                  ))}
                </div>
              )}
              {replyToId && (
                <div className="mb-1.5 flex items-center justify-between text-[10px] font-bold text-[#2557FF]">
                  <span>Replying to thread…</span>
                  <button type="button" onClick={() => setReplyToId(null)}>
                    Cancel
                  </button>
                </div>
              )}
              <div className="flex gap-2">
                <input
                  value={commentText}
                  onChange={(e) => setCommentText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && mentionSuggestions.length > 0) {
                      e.preventDefault();
                      selectMention(mentionSuggestions[0]);
                    }
                  }}
                  placeholder="Write a comment… (type @ to mention)"
                  className="flex-1 rounded-xl border border-[#171614]/20 bg-[#FCF9F3] px-3 py-2 text-xs outline-none focus:border-[#2557FF]"
                />
                <button
                  type="submit"
                  className="flex h-9 w-9 items-center justify-center rounded-xl border border-[#171614] bg-[#171614] text-[#C8F135]"
                >
                  <Send className="h-3.5 w-3.5" />
                </button>
              </div>
            </form>
          )}
        </motion.aside>
      )}
    </AnimatePresence>
  );
}
