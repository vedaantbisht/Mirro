import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Sparkles,
  MessageSquare,
  History,
  Share2,
  Search,
  Wifi,
  WifiOff,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import type { BoardRole } from '@mirro/shared';
import { api, type BoardCollaborator } from '../lib/api';
import { useAppStore } from '../stores/appStore';
import { useBoardSync } from '../collaboration/useBoardSync';
import { WhiteboardCanvas } from '../canvas/WhiteboardCanvas';
import { BoardDrawers } from '../components/BoardDrawers';

interface BoardPageProps {
  boardId: string;
  shareToken?: string;
  focusObjectId?: string;
}

export function BoardPage({ boardId, shareToken, focusObjectId }: BoardPageProps) {
  const sessionToken = useAppStore((s) => s.token);
  const sessionUser = useAppStore((s) => s.user);
  const navigate = useAppStore((s) => s.navigate);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const pendingAiCommand = useAppStore((s) => s.pendingAiCommand);
  const clearAiCommand = useAppStore((s) => s.clearAiCommand);
  const pushToast = useAppStore((s) => s.pushToast);

  const activeToken = shareToken || sessionToken;
  const activeUser = sessionUser ?? {
    id: `guest_${boardId.slice(-4)}`,
    name: 'Shared Collaborator',
    color: '#2557FF',
  };

  const [boardTitle, setBoardTitle] = useState('Loading board…');
  const [role, setRole] = useState<BoardRole>('VIEWER');
  const [members, setMembers] = useState<BoardCollaborator[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [metaLoaded, setMetaLoaded] = useState(false);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [focusObjectIds, setFocusObjectIds] = useState<string[]>([]);
  const [drawerMode, setDrawerMode] = useState<'ai' | 'comments' | 'history' | 'share' | null>(null);
  const [aiTab, setAiTab] = useState<'cluster' | 'diagram' | 'summary'>('cluster');
  const [commentTargetId, setCommentTargetId] = useState<string | null>(null);

  useEffect(() => {
    if (!activeToken) {
      setLoadError('Sign in or open a valid share link to access this board.');
      return;
    }
    setMetaLoaded(false);
    setLoadError(null);
    api
      .getBoard(activeToken, boardId)
      .then((res) => {
        setBoardTitle(res.board.title);
        setRole(res.role);
        setMembers(res.members);
        setMetaLoaded(true);
      })
      .catch((err) => {
        setLoadError((err as Error).message);
      });
  }, [activeToken, boardId]);

  const sync = useBoardSync({
    boardId,
    token: metaLoaded ? activeToken : null,
    user: activeUser,
    role,
  });

  // React to AI commands triggered from Ctrl+K Command Palette
  useEffect(() => {
    if (!pendingAiCommand) return;
    if (pendingAiCommand.kind === 'cluster') {
      setAiTab('cluster');
      setDrawerMode('ai');
    } else if (pendingAiCommand.kind === 'diagram') {
      setAiTab('diagram');
      setDrawerMode('ai');
    } else if (pendingAiCommand.kind === 'summary' || pendingAiCommand.kind === 'questions') {
      setAiTab('summary');
      setDrawerMode('ai');
    }
    clearAiCommand();
  }, [pendingAiCommand, clearAiCommand]);

  // Share selection awareness with collaborators
  useEffect(() => {
    sync.updateSelectionAwareness(selectedIds);
  }, [selectedIds]); // eslint-disable-line react-hooks/exhaustive-deps

  const handleRenameBoard = async (nextTitle: string) => {
    const trimmed = nextTitle.trim();
    if (!trimmed || trimmed === boardTitle || !activeToken) return;
    setBoardTitle(trimmed);
    try {
      await api.updateBoard(activeToken, boardId, { title: trimmed });
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  if (loadError) {
    return (
      <div className="paper-texture flex min-h-screen flex-col items-center justify-center px-6 text-center">
        <div className="studio-card-hard max-w-md rounded-3xl p-8">
          <AlertTriangle className="mx-auto mb-3 h-10 w-10 text-[#FF5D47]" />
          <h1 className="font-display text-2xl font-bold">Cannot open board</h1>
          <p className="mt-2 text-sm text-[#59554C]">{loadError}</p>
          <button
            onClick={() => navigate({ page: sessionToken ? 'dashboard' : 'landing' })}
            className="studio-btn-primary mt-6 rounded-xl px-5 py-2.5 text-sm font-bold"
          >
            Go Back
          </button>
        </div>
      </div>
    );
  }

  const canEdit = role === 'OWNER' || role === 'EDITOR';

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#F5F0E6]">
      {/* Floating Top Studio Bar */}
      <header className="pointer-events-none fixed top-3 right-4 left-4 z-40 flex items-center justify-between gap-3">
        {/* Left Pill: Home + Editable Title + Role */}
        <div className="studio-panel pointer-events-auto flex items-center gap-2 rounded-2xl px-2.5 py-1.5">
          <button
            onClick={() => navigate({ page: sessionToken ? 'dashboard' : 'landing' })}
            title="Back to workspace"
            className="flex h-8 w-8 items-center justify-center rounded-xl transition hover:bg-[#171614]/10"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="h-5 w-px bg-[#171614]/15" />
          {canEdit ? (
            <input
              value={boardTitle}
              onChange={(e) => setBoardTitle(e.target.value)}
              onBlur={(e) => handleRenameBoard(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="font-display w-40 bg-transparent text-base font-bold outline-none sm:w-56"
            />
          ) : (
            <span className="font-display truncate text-base font-bold">{boardTitle}</span>
          )}
          <span className="font-mono-tech hidden rounded-full border border-[#171614]/20 bg-[#EFE9DD] px-2 py-0.5 text-[9px] font-bold uppercase sm:inline-block">
            {role}
          </span>
        </div>

        {/* Right Pill: Status + Presence + Actions */}
        <div className="studio-panel pointer-events-auto flex items-center gap-1.5 rounded-2xl px-2 py-1.5">
          {/* Sync status indicator */}
          <span
            className={`font-mono-tech hidden items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold md:inline-flex ${
              sync.status === 'synced'
                ? 'bg-[#C8F135]/55 text-[#171614]'
                : sync.status === 'offline'
                  ? 'bg-[#FFB578]/60 text-[#171614]'
                  : sync.status === 'error'
                    ? 'bg-[#FF5D47]/25 text-[#FF5D47]'
                    : 'bg-[#A9C4FF]/55 text-[#171614]'
            }`}
            title={sync.errorMessage ?? undefined}
          >
            {sync.status === 'synced' ? (
              <Wifi className="h-3 w-3" />
            ) : sync.status === 'offline' ? (
              <WifiOff className="h-3 w-3" />
            ) : (
              <Loader2 className="h-3 w-3 animate-spin" />
            )}
            {sync.status === 'synced'
              ? 'Synced'
              : sync.status === 'offline'
                ? 'Offline · Saved'
                : sync.status === 'error'
                  ? 'Auth Error'
                  : 'Syncing'}
          </span>

          {/* Collaborator Presence Stack */}
          {sync.collaborators.length > 0 && (
            <div className="flex -space-x-1.5 px-1">
              {sync.collaborators.slice(0, 4).map((c) => (
                <span
                  key={c.clientId}
                  title={`${c.name} (${c.role})`}
                  className="flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#FCF9F3] text-[10px] font-bold text-[#FCF9F3] shadow-sm"
                  style={{ backgroundColor: c.color }}
                >
                  {c.name.slice(0, 1).toUpperCase()}
                </span>
              ))}
            </div>
          )}

          <button
            onClick={() => setCommandPaletteOpen(true)}
            title="Search & commands (Ctrl+K)"
            className="flex h-8 w-8 items-center justify-center rounded-xl transition hover:bg-[#171614]/10"
          >
            <Search className="h-4 w-4" />
          </button>

          <button
            onClick={() => setDrawerMode((m) => (m === 'comments' ? null : 'comments'))}
            title="Comments"
            className={`relative flex h-8 w-8 items-center justify-center rounded-xl transition ${
              drawerMode === 'comments' ? 'bg-[#171614] text-[#C8F135]' : 'hover:bg-[#171614]/10'
            }`}
          >
            <MessageSquare className="h-4 w-4" />
          </button>

          <button
            onClick={() => setDrawerMode((m) => (m === 'history' ? null : 'history'))}
            title="Version History"
            className={`flex h-8 w-8 items-center justify-center rounded-xl transition ${
              drawerMode === 'history' ? 'bg-[#171614] text-[#C8F135]' : 'hover:bg-[#171614]/10'
            }`}
          >
            <History className="h-4 w-4" />
          </button>

          <button
            onClick={() => setDrawerMode((m) => (m === 'share' ? null : 'share'))}
            title="Share & Permissions"
            className={`flex h-8 items-center gap-1 rounded-xl px-2.5 text-xs font-bold transition ${
              drawerMode === 'share'
                ? 'bg-[#171614] text-[#FCF9F3]'
                : 'border border-[#171614]/15 bg-[#EFE9DD] hover:bg-[#171614]/10'
            }`}
          >
            <Share2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Share</span>
          </button>

          <button
            onClick={() => setDrawerMode((m) => (m === 'ai' ? null : 'ai'))}
            className="studio-btn-accent flex h-8 items-center gap-1.5 rounded-xl px-3 text-xs font-bold"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">AI Studio</span>
          </button>
        </div>
      </header>

      {/* Main Infinite Canvas */}
      <WhiteboardCanvas
        objects={sync.objects}
        comments={sync.comments}
        collaborators={sync.collaborators}
        canEdit={canEdit}
        canUndo={sync.canUndo}
        canRedo={sync.canRedo}
        selectedIds={selectedIds}
        focusObjectId={focusObjectId}
        focusObjectIds={focusObjectIds}
        onSelectChange={setSelectedIds}
        onAddObject={(input) => sync.addObject(input)}
        onPatchObject={(id, patch) => sync.patchObject(id, patch)}
        onBatchMove={(moves) => sync.batchMoveObjects(moves)}
        onResizeConnectorEndpoint={sync.resizeConnectorEndpoint}
        onRemoveObjects={(ids) => sync.removeObjects(ids)}
        onUndo={sync.undo}
        onRedo={sync.redo}
        onCursorMove={sync.updateCursor}
        onCursorLeave={sync.clearCursor}
        onOpenAiCluster={() => {
          setAiTab('cluster');
          setDrawerMode('ai');
        }}
        onCommentOnObject={(objId) => {
          setCommentTargetId(objId);
          setDrawerMode('comments');
        }}
      />

      {/* Side Drawers (AI Studio, Comments, Version History, Share) */}
      {activeToken && (
        <BoardDrawers
          mode={drawerMode}
          boardId={boardId}
          token={activeToken}
          role={role}
          members={members}
          objects={sync.objects}
          comments={sync.comments}
          selectedIds={selectedIds}
          focusedCommentObjectId={commentTargetId}
          initialAiTab={aiTab}
          onClose={() => setDrawerMode(null)}
          onUndoLast={sync.undo}
          onRegisterAiUndo={sync.registerAiUndo}
          onDiagramApplied={setFocusObjectIds}
        />
      )}
    </div>
  );
}
