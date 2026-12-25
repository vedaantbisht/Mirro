import { useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import {
  Search,
  Sparkles,
  StickyNote,
  LayoutGrid,
  GitBranch,
  FileText,
  HelpCircle,
  ArrowRight,
  CornerDownLeft,
  Loader2,
} from 'lucide-react';
import { api } from '../lib/api';
import { useAppStore } from '../stores/appStore';

interface CommandItem {
  id: string;
  group: 'AI Actions' | 'Boards' | 'Board Objects';
  title: string;
  subtitle: string;
  accent?: string;
  icon: typeof Sparkles;
  run: () => void;
}

export function CommandPalette() {
  const open = useAppStore((s) => s.commandPaletteOpen);
  const setOpen = useAppStore((s) => s.setCommandPaletteOpen);
  const token = useAppStore((s) => s.token);
  const view = useAppStore((s) => s.view);
  const navigate = useAppStore((s) => s.navigate);
  const queueAiCommand = useAppStore((s) => s.queueAiCommand);

  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);
  const [boards, setBoards] = useState<Array<{ id: string; title: string; description: string; accentColor: string }>>([]);
  const [objects, setObjects] = useState<
    Array<{ boardId: string; boardTitle: string; id: string; type: string; text: string; color: string }>
  >([]);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Global Ctrl+K / Cmd+K toggle
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen(!useAppStore.getState().commandPaletteOpen);
      } else if (e.key === 'Escape' && useAppStore.getState().commandPaletteOpen) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setOpen]);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIdx(0);
      return;
    }
    setTimeout(() => inputRef.current?.focus(), 40);
  }, [open]);

  // Live search via API
  useEffect(() => {
    if (!open || !token) return;
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      api
        .search(token, query)
        .then((res) => {
          if (cancelled) return;
          setBoards(res.boards);
          setObjects(res.objects);
        })
        .catch(() => {
          if (!cancelled) {
            setBoards([]);
            setObjects([]);
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, query, token]);

  const items = useMemo<CommandItem[]>(() => {
    const list: CommandItem[] = [];
    const q = query.trim().toLowerCase();

    const aiActions: CommandItem[] = [
      {
        id: 'ai-cluster',
        group: 'AI Actions',
        title: 'Cluster selected sticky notes',
        subtitle: 'Group notes into labeled theme frames',
        accent: '#C8F135',
        icon: Sparkles,
        run: () => {
          if (view.page === 'board') queueAiCommand('cluster');
          setOpen(false);
        },
      },
      {
        id: 'ai-summary',
        group: 'AI Actions',
        title: 'Summarize this board',
        subtitle: 'Grounded summary, decisions, actions & open questions',
        accent: '#A9C4FF',
        icon: FileText,
        run: () => {
          if (view.page === 'board') queueAiCommand('summary');
          setOpen(false);
        },
      },
      {
        id: 'ai-diagram',
        group: 'AI Actions',
        title: 'Generate a flowchart',
        subtitle: 'Turn text into connected shapes with clean layout',
        accent: '#FFE66D',
        icon: GitBranch,
        run: () => {
          if (view.page === 'board') queueAiCommand('diagram');
          setOpen(false);
        },
      },
      {
        id: 'ai-questions',
        group: 'AI Actions',
        title: 'Find unresolved questions',
        subtitle: 'Extract every open question across notes & comments',
        accent: '#FF7D6B',
        icon: HelpCircle,
        run: () => {
          if (view.page === 'board') queueAiCommand('questions');
          setOpen(false);
        },
      },
    ];

    if (view.page === 'board') {
      for (const act of aiActions) {
        if (!q || act.title.toLowerCase().includes(q) || act.subtitle.toLowerCase().includes(q)) {
          list.push(act);
        }
      }
    }

    for (const b of boards) {
      list.push({
        id: `board-${b.id}`,
        group: 'Boards',
        title: b.title,
        subtitle: b.description || 'Open collaborative whiteboard',
        accent: b.accentColor,
        icon: LayoutGrid,
        run: () => {
          navigate({ page: 'board', boardId: b.id });
          setOpen(false);
        },
      });
    }

    for (const obj of objects) {
      list.push({
        id: `obj-${obj.id}`,
        group: 'Board Objects',
        title: obj.text.slice(0, 72),
        subtitle: `${obj.type} · in ${obj.boardTitle}`,
        accent: obj.color,
        icon: StickyNote,
        run: () => {
          navigate({ page: 'board', boardId: obj.boardId, focusObjectId: obj.id });
          setOpen(false);
        },
      });
    }

    return list;
  }, [boards, objects, query, view.page, navigate, queueAiCommand, setOpen]);

  useEffect(() => {
    setActiveIdx(0);
  }, [items.length, query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i + 1) % items.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => (items.length ? (i - 1 + items.length) % items.length : 0));
    } else if (e.key === 'Enter' && items[activeIdx]) {
      e.preventDefault();
      items[activeIdx].run();
    }
  };

  const grouped = useMemo(() => {
    const groups = new Map<string, Array<{ item: CommandItem; index: number }>>();
    items.forEach((item, index) => {
      if (!groups.has(item.group)) groups.set(item.group, []);
      groups.get(item.group)!.push({ item, index });
    });
    return Array.from(groups.entries());
  }, [items]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.14 }}
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-50 flex items-start justify-center bg-[#171614]/45 px-4 pt-[12vh] backdrop-blur-[2px]"
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: -12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -8 }}
            transition={{ type: 'spring', damping: 26, stiffness: 360 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl overflow-hidden rounded-2xl border-2 border-[#171614] bg-[#FCF9F3] shadow-[8px_8px_0_#171614]"
          >
            {/* Expanding Search Header */}
            <div className="flex items-center gap-3 border-b-2 border-[#171614]/12 px-5 py-4">
              {loading ? (
                <Loader2 className="h-5 w-5 shrink-0 animate-spin text-[#2557FF]" />
              ) : (
                <Search className="h-5 w-5 shrink-0 text-[#171614]" />
              )}
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder="Search sticky notes, boards, or run an AI command…"
                className="w-full bg-transparent text-base font-medium text-[#171614] placeholder:text-[#59554C]/65 outline-none"
              />
              <kbd className="font-mono-tech hidden shrink-0 rounded-md border border-[#171614]/20 bg-[#EFE9DD] px-2 py-0.5 text-[10px] font-semibold text-[#59554C] sm:inline-block">
                ESC
              </kbd>
            </div>

            {/* Results */}
            <div className="max-h-[54vh] overflow-y-auto p-2.5">
              {items.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-center">
                  <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl border-2 border-[#171614] bg-[#FFE66D] shadow-[3px_3px_0_#171614]">
                    <Search className="h-5 w-5" />
                  </div>
                  <p className="font-display text-lg font-semibold text-[#171614]">
                    Nothing matched “{query}”
                  </p>
                  <p className="mt-1 text-sm text-[#59554C]">
                    Try searching a sticky note keyword, board title, or clear the query for AI actions.
                  </p>
                </div>
              ) : (
                grouped.map(([groupName, entries]) => (
                  <div key={groupName} className="mb-3 last:mb-1">
                    <div className="font-mono-tech px-3 py-1.5 text-[10px] font-semibold tracking-widest text-[#59554C] uppercase">
                      {groupName}
                    </div>
                    {entries.map(({ item, index }) => {
                      const Icon = item.icon;
                      const active = index === activeIdx;
                      return (
                        <button
                          key={item.id}
                          onMouseEnter={() => setActiveIdx(index)}
                          onClick={item.run}
                          className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                            active
                              ? 'bg-[#171614] text-[#FCF9F3]'
                              : 'text-[#171614] hover:bg-[#EFE9DD]'
                          }`}
                        >
                          <div
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#171614]/20"
                            style={{ backgroundColor: item.accent ?? '#EFE9DD', color: '#171614' }}
                          >
                            <Icon className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-sm font-semibold">{item.title}</div>
                            <div
                              className={`truncate text-xs ${
                                active ? 'text-[#FCF9F3]/70' : 'text-[#59554C]'
                              }`}
                            >
                              {item.subtitle}
                            </div>
                          </div>
                          {active && <ArrowRight className="h-4 w-4 shrink-0 text-[#C8F135]" />}
                        </button>
                      );
                    })}
                  </div>
                ))
              )}
            </div>

            {/* Footer */}
            <div className="flex items-center justify-between border-t border-[#171614]/12 bg-[#EFE9DD]/60 px-4 py-2 text-[11px] font-medium text-[#59554C]">
              <div className="flex items-center gap-3">
                <span className="flex items-center gap-1">
                  <kbd className="font-mono-tech rounded border border-[#171614]/20 bg-[#FCF9F3] px-1.5 py-0.5 text-[10px]">
                    ↑↓
                  </kbd>
                  navigate
                </span>
                <span className="flex items-center gap-1">
                  <kbd className="font-mono-tech rounded border border-[#171614]/20 bg-[#FCF9F3] px-1.5 py-0.5 text-[10px]">
                    <CornerDownLeft className="inline h-3 w-3" />
                  </kbd>
                  run
                </span>
              </div>
              <span className="font-mono-tech text-[10px] font-semibold">MIRRO COMMAND</span>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
