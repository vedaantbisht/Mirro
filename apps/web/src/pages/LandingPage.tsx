import { useState } from 'react';
import { motion } from 'motion/react';
import {
  ArrowRight,
  Sparkles,
  Users,
  WifiOff,
  History,
  GitBranch,
  Plus,
  MousePointer2,
} from 'lucide-react';
import { useAppStore } from '../stores/appStore';

interface DemoNote {
  id: string;
  text: string;
  color: string;
  x: number;
  y: number;
  rotate: number;
}

const INITIAL_DEMO_NOTES: DemoNote[] = [
  { id: 'd1', text: 'Cluster research notes in one click', color: '#C8F135', x: 24, y: 34, rotate: -2.2 },
  { id: 'd2', text: 'Two teammates moving cursors live', color: '#FFE66D', x: 205, y: 26, rotate: 1.8 },
  { id: 'd3', text: 'Works offline via IndexedDB sync', color: '#A9C4FF', x: 84, y: 162, rotate: 1.2 },
  { id: 'd4', text: 'Turn prompts into flowcharts', color: '#FF7D6B', x: 256, y: 148, rotate: -1.6 },
];

export function LandingPage() {
  const token = useAppStore((s) => s.token);
  const navigate = useAppStore((s) => s.navigate);
  const setAuthModalOpen = useAppStore((s) => s.setAuthModalOpen);
  const startDemoAndEnter = useAppStore((s) => s.startDemoAndEnter);

  const [demoNotes, setDemoNotes] = useState<DemoNote[]>(INITIAL_DEMO_NOTES);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [starting, setStarting] = useState(false);

  const handleLaunch = async (directBoard = false) => {
    if (token && !directBoard) {
      navigate({ page: 'dashboard' });
      return;
    }
    setStarting(true);
    await startDemoAndEnter(directBoard);
    setStarting(false);
  };

  const handleAddMiniNote = () => {
    const colors = ['#FFE66D', '#C8F135', '#7CE8C4', '#FFB578', '#A9C4FF', '#FF7D6B'];
    const labels = [
      'Fresh studio idea!',
      'Drag me around the canvas',
      'Decision: Ship MVP fast',
      'Open question: Dark grid?',
    ];
    const idx = demoNotes.length;
    setDemoNotes((prev) => [
      ...prev,
      {
        id: `d_${Date.now()}`,
        text: labels[idx % labels.length],
        color: colors[idx % colors.length],
        x: 40 + ((idx * 37) % 210),
        y: 50 + ((idx * 29) % 130),
        rotate: ((idx % 2 === 0 ? -1 : 1) * ((idx % 3) + 1)) * 0.9,
      },
    ]);
  };

  return (
    <div className="paper-texture min-h-screen overflow-x-clip text-[#171614]">
      {/* Navigation */}
      <header className="sticky top-0 z-30 border-b border-[#171614]/10 bg-[#F7F3EB]/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl border-2 border-[#171614] bg-[#C8F135] shadow-[2px_2px_0_#171614]">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none">
                <rect x="3" y="4" width="8" height="8" rx="2" fill="#171614" />
                <rect x="13" y="12" width="8" height="8" rx="2" fill="#2557FF" />
                <path d="M11 8C15 8 15 16 13 16" stroke="#171614" strokeWidth="2.2" strokeLinecap="round" />
              </svg>
            </div>
            <span className="font-display text-2xl font-extrabold tracking-tight">MIRRO</span>
            <span className="font-mono-tech hidden rounded-full border border-[#171614]/20 bg-[#FCF9F3] px-2 py-0.5 text-[10px] font-semibold uppercase sm:inline-block">
              Living Workspace
            </span>
          </div>

          <nav className="flex items-center gap-3">
            <a
              href="#capabilities"
              className="hidden text-sm font-semibold text-[#59554C] transition hover:text-[#171614] md:inline-block"
            >
              Capabilities
            </a>
            <button
              onClick={() => (token ? navigate({ page: 'dashboard' }) : setAuthModalOpen(true))}
              className="rounded-xl px-4 py-2 text-sm font-bold text-[#171614] transition hover:bg-[#EFE9DD]"
            >
              {token ? 'Open Dashboard' : 'Sign In'}
            </button>
            <button
              disabled={starting}
              onClick={() => handleLaunch(true)}
              className="studio-btn-accent flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-bold"
            >
              {starting ? 'Opening…' : 'Try Canvas'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </nav>
        </div>
      </header>

      {/* Hero Section — Asymmetric Editorial Studio */}
      <section className="mx-auto grid max-w-7xl grid-cols-1 items-center gap-12 px-6 pt-14 pb-20 lg:grid-cols-12 lg:pt-20">
        <div className="lg:col-span-6">
          <motion.div
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.45 }}
            className="mb-5 inline-flex items-center gap-2 rounded-full border-2 border-[#171614] bg-[#FCF9F3] px-3.5 py-1 text-xs font-bold shadow-[3px_3px_0_#171614]"
          >
            <span className="h-2 w-2 rounded-full bg-[#12B886]" />
            Yjs Real-Time · Offline Ready · AI Powered
          </motion.div>

          <motion.h1
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.55, delay: 0.06 }}
            className="font-display text-5xl leading-[1.02] font-bold tracking-tight sm:text-6xl lg:text-[4.4rem]"
          >
            Think out loud on an{' '}
            <span className="relative inline-block italic text-[#2557FF]">
              alive
              <svg
                className="absolute -bottom-1 left-0 w-full"
                height="12"
                viewBox="0 0 180 12"
                fill="none"
                preserveAspectRatio="none"
              >
                <path
                  d="M2 9C48 2 132 2 178 9"
                  stroke="#C8F135"
                  strokeWidth="6"
                  strokeLinecap="round"
                />
              </svg>
            </span>{' '}
            infinite wall.
          </motion.h1>

          <motion.p
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.14 }}
            className="mt-6 max-w-xl text-lg leading-relaxed text-[#59554C]"
          >
            MIRRO is a collaborative digital studio where sticky notes, live cursors, offline edits, version history, and grounded AI share one authoritative canvas.
          </motion.p>

          <motion.div
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.2 }}
            className="mt-8 flex flex-wrap items-center gap-4"
          >
            <button
              disabled={starting}
              onClick={() => handleLaunch(false)}
              className="studio-btn-primary flex items-center gap-2 rounded-2xl px-6 py-3.5 text-base font-bold"
            >
              {starting ? 'Launching studio…' : 'Launch Demo Studio'}
              <ArrowRight className="h-5 w-5" />
            </button>
            <button
              onClick={() => setAuthModalOpen(true)}
              className="flex items-center gap-2 rounded-2xl border-2 border-[#171614] bg-[#FCF9F3] px-5 py-3.5 text-base font-bold transition hover:bg-[#EFE9DD]"
            >
              Create Account
            </button>
          </motion.div>

          <div className="font-mono-tech mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-[11px] font-semibold text-[#59554C]">
            <span>● RBAC enforced server-side</span>
            <span>● Forward-compensating restore</span>
            <span>● Ctrl+K Command Palette</span>
          </div>
        </div>

        {/* Interactive Miniature Whiteboard Demo right in the hero */}
        <motion.div
          initial={{ opacity: 0, scale: 0.96, rotate: 0.6 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ duration: 0.6, delay: 0.12 }}
          className="lg:col-span-6"
        >
          <div className="relative overflow-hidden rounded-3xl border-2 border-[#171614] bg-[#EFE9DD] shadow-[10px_10px_0_#171614]">
            {/* Mini toolbar header */}
            <div className="flex items-center justify-between border-b-2 border-[#171614]/15 bg-[#FCF9F3] px-4 py-2.5">
              <div className="flex items-center gap-2">
                <span className="h-3 w-3 rounded-full border border-[#171614]/30 bg-[#FF5D47]" />
                <span className="h-3 w-3 rounded-full border border-[#171614]/30 bg-[#FFE66D]" />
                <span className="h-3 w-3 rounded-full border border-[#171614]/30 bg-[#C8F135]" />
                <span className="font-mono-tech ml-2 text-[11px] font-semibold text-[#59554C]">
                  interactive-demo.mirro — drag any note
                </span>
              </div>
              <button
                onClick={handleAddMiniNote}
                className="flex items-center gap-1 rounded-lg border border-[#171614] bg-[#C8F135] px-2.5 py-1 text-[11px] font-bold hover:brightness-95"
              >
                <Plus className="h-3 w-3" />
                Add note
              </button>
            </div>

            {/* Interactive dot canvas */}
            <div
              className="paper-texture relative h-[360px] w-full overflow-hidden"
              onPointerMove={(e) => {
                if (!draggingId) return;
                const rect = e.currentTarget.getBoundingClientRect();
                const nx = Math.max(8, Math.min(rect.width - 170, e.clientX - rect.left - dragOffset.x));
                const ny = Math.max(8, Math.min(rect.height - 110, e.clientY - rect.top - dragOffset.y));
                setDemoNotes((prev) =>
                  prev.map((n) => (n.id === draggingId ? { ...n, x: nx, y: ny } : n))
                );
              }}
              onPointerUp={() => setDraggingId(null)}
              onPointerLeave={() => setDraggingId(null)}
            >
              {/* Decorative connector */}
              <svg className="pointer-events-none absolute inset-0 h-full w-full">
                <path
                  d="M170 88 C 210 88, 195 170, 250 185"
                  stroke="#171614"
                  strokeWidth="2"
                  strokeDasharray="6 4"
                  fill="none"
                  opacity="0.3"
                />
              </svg>

              {demoNotes.map((note) => (
                <motion.div
                  key={note.id}
                  initial={{ scale: 0.7, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1, rotate: draggingId === note.id ? 0 : note.rotate }}
                  transition={{ type: 'spring', stiffness: 320, damping: 24 }}
                  onPointerDown={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    setDraggingId(note.id);
                    setDragOffset({ x: e.clientX - rect.left, y: e.clientY - rect.top });
                  }}
                  style={{ left: note.x, top: note.y, backgroundColor: note.color }}
                  className="absolute w-40 cursor-grab rounded-lg border border-[#171614]/20 p-3.5 shadow-[0_10px_24px_-10px_rgba(23,22,20,0.28)] select-none active:cursor-grabbing active:shadow-2xl"
                >
                  <div className="mx-auto -mt-5 mb-2 h-3 w-12 rounded-sm bg-[#FCF9F3]/75 shadow-sm" />
                  <p className="text-xs leading-snug font-bold text-[#171614]">{note.text}</p>
                </motion.div>
              ))}

              {/* Animated simulated collaborator cursor */}
              <motion.div
                animate={{
                  x: [280, 120, 210, 280],
                  y: [95, 210, 260, 95],
                }}
                transition={{ duration: 9, repeat: Infinity, ease: 'easeInOut' }}
                className="pointer-events-none absolute top-0 left-0 flex items-start gap-1"
              >
                <MousePointer2 className="h-5 w-5 fill-[#2557FF] text-[#FCF9F3]" />
                <span className="mt-3 rounded-full bg-[#2557FF] px-2 py-0.5 text-[10px] font-bold text-[#FCF9F3] shadow">
                  Maya
                </span>
              </motion.div>

              <motion.div
                animate={{
                  x: [60, 240, 140, 60],
                  y: [250, 120, 60, 250],
                }}
                transition={{ duration: 11, repeat: Infinity, ease: 'easeInOut' }}
                className="pointer-events-none absolute top-0 left-0 flex items-start gap-1"
              >
                <MousePointer2 className="h-5 w-5 fill-[#FF5D47] text-[#FCF9F3]" />
                <span className="mt-3 rounded-full bg-[#FF5D47] px-2 py-0.5 text-[10px] font-bold text-[#FCF9F3] shadow">
                  Dev
                </span>
              </motion.div>
            </div>
          </div>
        </motion.div>
      </section>

      {/* Capabilities Asymmetric Grid */}
      <section id="capabilities" className="mx-auto max-w-7xl px-6 py-16">
        <div className="mb-10 flex flex-col justify-between gap-4 md:flex-row md:items-end">
          <div>
            <span className="font-mono-tech text-xs font-bold tracking-widest text-[#2557FF] uppercase">
              Built like a real studio tool
            </span>
            <h2 className="font-display mt-2 text-4xl font-bold tracking-tight">
              Not another blank canvas clone.
            </h2>
          </div>
          <p className="max-w-md text-sm text-[#59554C]">
            Every object, comment, AI layout, and version restore flows through a single authoritative Yjs document backed by PostgreSQL.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-5 md:grid-cols-12">
          <div className="studio-card-hard rounded-2xl p-6 md:col-span-7 bg-[#C8F135]">
            <Users className="mb-4 h-7 w-7" />
            <h3 className="font-display text-2xl font-bold">Real-Time Multi-User Sync</h3>
            <p className="mt-2 max-w-lg text-sm leading-relaxed text-[#171614]/80">
              Live cursors, awareness presence, instant object edits over Hocuspocus WebSockets, and strict server-side RBAC (Owner, Editor, Commenter, Viewer).
            </p>
          </div>

          <div className="studio-card-hard rounded-2xl p-6 md:col-span-5 bg-[#FCF9F3]">
            <WifiOff className="mb-4 h-7 w-7 text-[#2557FF]" />
            <h3 className="font-display text-2xl font-bold">Offline-First Editing</h3>
            <p className="mt-2 text-sm leading-relaxed text-[#59554C]">
              Keep sketching on a flaky connection with `y-indexeddb`. Reconnect and watch CRDT state merge automatically.
            </p>
          </div>

          <div className="studio-card-hard rounded-2xl p-6 md:col-span-4 bg-[#FFE66D]">
            <Sparkles className="mb-4 h-7 w-7" />
            <h3 className="font-display text-xl font-bold">AI Sticky Clustering</h3>
            <p className="mt-2 text-sm text-[#171614]/80">
              Select messy brainstorming notes to propose themed frames without deleting a single original note.
            </p>
          </div>

          <div className="studio-card-hard rounded-2xl p-6 md:col-span-4 bg-[#A9C4FF]">
            <GitBranch className="mb-4 h-7 w-7" />
            <h3 className="font-display text-xl font-bold">Text-to-Diagram</h3>
            <p className="mt-2 text-sm text-[#171614]/80">
              Turn plain English descriptions into Zod-validated nodes and curved connectors with deterministic layout.
            </p>
          </div>

          <div className="studio-card-hard rounded-2xl p-6 md:col-span-4 bg-[#FCF9F3]">
            <History className="mb-4 h-7 w-7 text-[#FF5D47]" />
            <h3 className="font-display text-xl font-bold">Safe Version Restore</h3>
            <p className="mt-2 text-sm text-[#59554C]">
              Save named checkpoints and restore with a forward-compensating Yjs transaction so live collaborators stay synced.
            </p>
          </div>
        </div>
      </section>

      <footer className="border-t border-[#171614]/10 py-8 text-center">
        <p className="font-mono-tech text-xs text-[#59554C]">
          MIRRO · The Living Workspace · Yjs + Hocuspocus + Fastify + PostgreSQL + BullMQ
        </p>
      </footer>
    </div>
  );
}
