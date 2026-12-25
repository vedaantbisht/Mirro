import { useEffect, useState, useCallback } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Plus,
  Search,
  LogOut,
  ArrowUpRight,
  Clock,
  Trash2,
  X,
  Layers,
  Activity,
  Sparkles,
} from 'lucide-react';
import type { BoardObject } from '@mirro/shared';
import { api, type ActivityItem, type BoardListItem } from '../lib/api';
import { useAppStore } from '../stores/appStore';

function MiniBoardPreview({ objects, accent }: { objects: BoardObject[]; accent: string }) {
  if (!objects || objects.length === 0) {
    return (
      <div className="paper-texture flex h-full w-full items-center justify-center">
        <div
          className="h-14 w-20 rounded-md border-2 border-dashed border-[#171614]/25"
          style={{ backgroundColor: `${accent}33` }}
        />
      </div>
    );
  }
  const minX = Math.min(...objects.map((o) => o.x)) - 60;
  const minY = Math.min(...objects.map((o) => o.y)) - 60;
  const maxX = Math.max(...objects.map((o) => o.x + o.w)) + 60;
  const maxY = Math.max(...objects.map((o) => o.y + o.h)) + 60;
  const vw = Math.max(300, maxX - minX);
  const vh = Math.max(200, maxY - minY);

  return (
    <svg
      viewBox={`${minX} ${minY} ${vw} ${vh}`}
      className="paper-texture h-full w-full"
      preserveAspectRatio="xMidYMid meet"
    >
      {objects.map((o) =>
        o.type === 'connector' ? null : (
          <rect
            key={o.id}
            x={o.x}
            y={o.y}
            width={Math.max(18, o.w)}
            height={Math.max(18, o.h)}
            rx={o.type === 'ellipse' ? Math.min(o.w, o.h) / 2 : 8}
            fill={o.type === 'frame' ? 'rgba(23,22,20,0.06)' : o.color || '#FFE66D'}
            stroke="#171614"
            strokeOpacity={o.type === 'frame' ? 0.2 : 0.45}
            strokeWidth={o.type === 'frame' ? 6 : 4}
          />
        )
      )}
    </svg>
  );
}

export function DashboardPage() {
  const token = useAppStore((s) => s.token);
  const user = useAppStore((s) => s.user);
  const navigate = useAppStore((s) => s.navigate);
  const logout = useAppStore((s) => s.logout);
  const setCommandPaletteOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const pushToast = useAppStore((s) => s.pushToast);

  const [boards, setBoards] = useState<BoardListItem[]>([]);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [template, setTemplate] = useState<'blank' | 'brainstorm' | 'product-sprint' | 'architecture'>('brainstorm');
  const [accentColor, setAccentColor] = useState('#C8F135');
  const [creating, setCreating] = useState(false);

  const loadData = useCallback(async () => {
    if (!token) return;
    setLoading(true);
    try {
      const [bRes, aRes] = await Promise.all([api.listBoards(token), api.getActivity(token)]);
      setBoards(bRes.boards);
      setActivity(aRes.activity);
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  }, [token, pushToast]);

  useEffect(() => {
    if (!token) {
      navigate({ page: 'landing' });
      return;
    }
    loadData();
  }, [token, navigate, loadData]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !title.trim()) return;
    setCreating(true);
    try {
      const res = await api.createBoard(token, {
        title: title.trim(),
        description: description.trim(),
        accentColor,
        template,
      });
      setCreateOpen(false);
      setTitle('');
      setDescription('');
      pushToast(`Created "${res.board.title}"`, 'success');
      navigate({ page: 'board', boardId: res.board.id });
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setCreating(false);
    }
  };

  const handleDelete = async (e: React.MouseEvent, boardId: string, boardTitle: string) => {
    e.stopPropagation();
    if (!token) return;
    try {
      await api.deleteBoard(token, boardId);
      setBoards((prev) => prev.filter((b) => b.id !== boardId));
      pushToast(`Deleted "${boardTitle}"`, 'info');
    } catch (err) {
      pushToast((err as Error).message, 'error');
    }
  };

  const featured = boards[0];
  const rest = boards.slice(1);

  return (
    <div className="paper-texture min-h-screen text-[#171614]">
      {/* Studio Header */}
      <header className="sticky top-0 z-30 border-b border-[#171614]/12 bg-[#F7F3EB]/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-6 py-3.5">
          <button
            onClick={() => navigate({ page: 'landing' })}
            className="flex items-center gap-2.5"
          >
            <div className="flex h-8 w-8 items-center justify-center rounded-lg border-2 border-[#171614] bg-[#C8F135] shadow-[2px_2px_0_#171614]">
              <Layers className="h-4 w-4" />
            </div>
            <span className="font-display text-xl font-extrabold tracking-tight">MIRRO</span>
          </button>

          {/* Animated Search / Command Trigger */}
          <button
            onClick={() => setCommandPaletteOpen(true)}
            className="flex flex-1 max-w-md items-center justify-between rounded-xl border-2 border-[#171614]/20 bg-[#FCF9F3] px-3.5 py-2 text-sm text-[#59554C] transition hover:border-[#171614] hover:shadow-[3px_3px_0_#C8F135]"
          >
            <span className="flex items-center gap-2 truncate">
              <Search className="h-4 w-4 shrink-0 text-[#171614]" />
              <span className="truncate">Search boards, notes, or AI commands…</span>
            </span>
            <kbd className="font-mono-tech ml-2 hidden rounded border border-[#171614]/20 bg-[#EFE9DD] px-1.5 py-0.5 text-[10px] font-bold sm:inline-block">
              Ctrl+K
            </kbd>
          </button>

          <div className="flex items-center gap-3">
            <button
              onClick={() => setCreateOpen(true)}
              className="studio-btn-accent flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-bold"
            >
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New Board</span>
            </button>
            <div className="flex items-center gap-2 rounded-full border border-[#171614]/15 bg-[#FCF9F3] py-1 pr-3 pl-1">
              <span
                className="flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-bold text-[#FCF9F3]"
                style={{ backgroundColor: user?.color ?? '#2557FF' }}
              >
                {(user?.name ?? 'U').slice(0, 2).toUpperCase()}
              </span>
              <span className="hidden text-xs font-bold md:inline">{user?.name}</span>
              <button
                onClick={logout}
                title="Sign out"
                className="ml-1 rounded-full p-1 text-[#59554C] hover:bg-[#EFE9DD] hover:text-[#171614]"
              >
                <LogOut className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-6 py-10">
        {/* Editorial Intro */}
        <div className="mb-10 flex flex-col justify-between gap-4 border-b-2 border-[#171614]/10 pb-8 md:flex-row md:items-end">
          <div>
            <span className="font-mono-tech text-[11px] font-bold tracking-widest text-[#2557FF] uppercase">
              Studio Workspace
            </span>
            <h1 className="font-display mt-1 text-4xl font-bold tracking-tight sm:text-5xl">
              Good to see you,{' '}
              <span className="italic">{user?.name?.split(' ')[0] || 'Creator'}.</span>
            </h1>
          </div>
          <div className="font-mono-tech text-xs font-semibold text-[#59554C]">
            {boards.length} {boards.length === 1 ? 'board' : 'boards'} active
          </div>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <div className="h-80 animate-pulse rounded-3xl bg-[#EFE9DD] lg:col-span-8" />
            <div className="h-80 animate-pulse rounded-3xl bg-[#EFE9DD] lg:col-span-4" />
          </div>
        ) : boards.length === 0 ? (
          <div className="studio-card-hard mx-auto max-w-xl rounded-3xl p-10 text-center">
            <div className="mx-auto mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-[#171614] bg-[#C8F135] shadow-[4px_4px_0_#171614]">
              <Sparkles className="h-7 w-7" />
            </div>
            <h2 className="font-display text-3xl font-bold">Your studio wall is clear.</h2>
            <p className="mt-2 text-sm text-[#59554C]">
              Spin up your first collaborative board from a template or blank canvas.
            </p>
            <button
              onClick={() => setCreateOpen(true)}
              className="studio-btn-primary mt-6 inline-flex items-center gap-2 rounded-2xl px-6 py-3 text-sm font-bold"
            >
              <Plus className="h-4 w-4" />
              Create First Board
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
            {/* Left / Main Asymmetric Area */}
            <div className="space-y-8 lg:col-span-8">
              {/* Featured Hero Board */}
              {featured && (
                <motion.div
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  onClick={() => navigate({ page: 'board', boardId: featured.id })}
                  className="group studio-card-hard cursor-pointer overflow-hidden rounded-3xl transition hover:-translate-y-0.5 hover:shadow-[7px_7px_0_#171614]"
                >
                  <div className="grid grid-cols-1 md:grid-cols-5">
                    <div className="h-56 overflow-hidden border-b-2 border-[#171614] md:col-span-3 md:h-64 md:border-r-2 md:border-b-0">
                      <MiniBoardPreview objects={featured.previewObjects} accent={featured.accentColor} />
                    </div>
                    <div className="flex flex-col justify-between p-6 md:col-span-2" style={{ backgroundColor: '#FCF9F3' }}>
                      <div>
                        <div className="mb-3 flex items-center justify-between">
                          <span
                            className="font-mono-tech rounded-full border border-[#171614] px-2.5 py-0.5 text-[10px] font-bold uppercase"
                            style={{ backgroundColor: featured.accentColor }}
                          >
                            Latest · {featured.role}
                          </span>
                          <ArrowUpRight className="h-5 w-5 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
                        </div>
                        <h2 className="font-display text-2xl font-bold leading-tight">
                          {featured.title}
                        </h2>
                        <p className="mt-2 text-xs leading-relaxed text-[#59554C]">
                          {featured.description || 'Infinite collaborative board with live cursors & AI tools.'}
                        </p>
                      </div>
                      <div className="mt-6 flex items-center justify-between border-t border-[#171614]/12 pt-3">
                        <span className="font-mono-tech text-[10px] font-semibold text-[#59554C]">
                          {featured.objectCount} objects
                        </span>
                        <div className="flex -space-x-2">
                          {featured.members.slice(0, 4).map((m) => (
                            <span
                              key={m.id}
                              title={m.name}
                              className="flex h-6 w-6 items-center justify-center rounded-full border-2 border-[#FCF9F3] text-[9px] font-bold text-[#FCF9F3]"
                              style={{ backgroundColor: m.color }}
                            >
                              {m.name.slice(0, 1).toUpperCase()}
                            </span>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                </motion.div>
              )}

              {/* Other Boards */}
              {rest.length > 0 && (
                <div>
                  <h3 className="font-mono-tech mb-4 text-[11px] font-bold tracking-widest text-[#59554C] uppercase">
                    All Studio Boards
                  </h3>
                  <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                    {rest.map((board, idx) => (
                      <motion.div
                        key={board.id}
                        initial={{ opacity: 0, y: 12 }}
                        animate={{ opacity: 1, y: 0 }}
                        transition={{ delay: idx * 0.04 }}
                        onClick={() => navigate({ page: 'board', boardId: board.id })}
                        className="group cursor-pointer overflow-hidden rounded-2xl border-2 border-[#171614] bg-[#FCF9F3] shadow-[4px_4px_0_#171614] transition hover:-translate-y-0.5 hover:shadow-[6px_6px_0_#171614]"
                      >
                        <div className="h-36 overflow-hidden border-b-2 border-[#171614]">
                          <MiniBoardPreview objects={board.previewObjects} accent={board.accentColor} />
                        </div>
                        <div className="p-4">
                          <div className="flex items-start justify-between gap-2">
                            <h4 className="font-display text-lg font-bold leading-snug">
                              {board.title}
                            </h4>
                            {board.role === 'OWNER' && (
                              <button
                                onClick={(e) => handleDelete(e, board.id, board.title)}
                                title="Delete board"
                                className="rounded-lg p-1 text-[#59554C] opacity-0 transition group-hover:opacity-100 hover:bg-[#FF5D47]/15 hover:text-[#FF5D47]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                          <div className="mt-2 flex items-center justify-between text-[10px] font-semibold text-[#59554C]">
                            <span className="font-mono-tech">{board.objectCount} objects · {board.role}</span>
                            <span className="flex items-center gap-1">
                              <Clock className="h-3 w-3" />
                              {new Date(board.updatedAt).toLocaleDateString()}
                            </span>
                          </div>
                        </div>
                      </motion.div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Right Sidebar: Studio Activity Ledger */}
            <aside className="space-y-6 lg:col-span-4">
              <div className="rounded-2xl border-2 border-[#171614] bg-[#EFE9DD] p-5">
                <div className="mb-4 flex items-center gap-2">
                  <Activity className="h-4 w-4 text-[#2557FF]" />
                  <h3 className="font-mono-tech text-[11px] font-bold tracking-widest uppercase">
                    Recent Activity
                  </h3>
                </div>
                {activity.length === 0 ? (
                  <p className="py-6 text-center text-xs text-[#59554C]">
                    Actions across your boards will appear here.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {activity.slice(0, 8).map((item) => (
                      <button
                        key={item.id}
                        onClick={() => navigate({ page: 'board', boardId: item.boardId })}
                        className="block w-full rounded-xl border border-[#171614]/12 bg-[#FCF9F3] p-3 text-left transition hover:border-[#171614]"
                      >
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="font-bold text-[#2557FF]">{item.userName}</span>
                          <span className="font-mono-tech text-[#59554C]">
                            {new Date(item.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                        <p className="mt-1 text-xs font-medium text-[#171614]">{item.summary}</p>
                        {item.boardTitle && (
                          <span className="font-mono-tech mt-1 inline-block text-[9px] text-[#59554C]">
                            in {item.boardTitle}
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          </div>
        )}
      </main>

      {/* Create Board Modal */}
      <AnimatePresence>
        {createOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setCreateOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-[#171614]/50 px-4 backdrop-blur-[2px]"
          >
            <motion.div
              initial={{ scale: 0.94, opacity: 0, y: 10 }}
              animate={{ scale: 1, opacity: 1, y: 0 }}
              exit={{ scale: 0.96, opacity: 0 }}
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg rounded-2xl border-2 border-[#171614] bg-[#FCF9F3] p-6 shadow-[8px_8px_0_#171614]"
            >
              <div className="mb-4 flex items-center justify-between">
                <h2 className="font-display text-2xl font-bold">New Studio Board</h2>
                <button onClick={() => setCreateOpen(false)} className="rounded-lg p-1 hover:bg-[#EFE9DD]">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <form onSubmit={handleCreate} className="space-y-4">
                <div>
                  <label className="font-mono-tech mb-1 block text-[10px] font-bold uppercase text-[#59554C]">
                    Title
                  </label>
                  <input
                    required
                    autoFocus
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Q1 Design Critique"
                    className="w-full rounded-xl border-2 border-[#171614]/20 bg-[#F7F3EB] px-3.5 py-2.5 text-sm font-semibold outline-none focus:border-[#2557FF]"
                  />
                </div>
                <div>
                  <label className="font-mono-tech mb-1 block text-[10px] font-bold uppercase text-[#59554C]">
                    Description (optional)
                  </label>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="Sticky-note synthesis and architecture flow"
                    className="w-full rounded-xl border border-[#171614]/20 bg-[#F7F3EB] px-3.5 py-2 text-sm outline-none focus:border-[#2557FF]"
                  />
                </div>
                <div>
                  <label className="font-mono-tech mb-1.5 block text-[10px] font-bold uppercase text-[#59554C]">
                    Start With Template
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: 'brainstorm', label: 'Brainstorm Wall' },
                        { id: 'product-sprint', label: '3-Day Sprint Flow' },
                        { id: 'architecture', label: 'System Architecture' },
                        { id: 'blank', label: 'Blank Canvas' },
                      ] as const
                    ).map((t) => (
                      <button
                        type="button"
                        key={t.id}
                        onClick={() => setTemplate(t.id)}
                        className={`rounded-xl border-2 px-3 py-2 text-left text-xs font-bold transition ${
                          template === t.id
                            ? 'border-[#171614] bg-[#C8F135]'
                            : 'border-[#171614]/15 bg-[#F7F3EB] hover:border-[#171614]/40'
                        }`}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div>
                  <label className="font-mono-tech mb-1.5 block text-[10px] font-bold uppercase text-[#59554C]">
                    Accent
                  </label>
                  <div className="flex gap-2">
                    {['#C8F135', '#FFE66D', '#2557FF', '#FF5D47', '#7CE8C4', '#FFB578'].map((hex) => (
                      <button
                        type="button"
                        key={hex}
                        onClick={() => setAccentColor(hex)}
                        className={`h-7 w-7 rounded-full border-2 ${
                          accentColor === hex ? 'border-[#171614] scale-110' : 'border-transparent'
                        }`}
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setCreateOpen(false)}
                    className="rounded-xl px-4 py-2 text-sm font-bold text-[#59554C] hover:bg-[#EFE9DD]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={creating}
                    className="studio-btn-primary rounded-xl px-5 py-2 text-sm font-bold"
                  >
                    {creating ? 'Creating…' : 'Open Board'}
                  </button>
                </div>
              </form>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
