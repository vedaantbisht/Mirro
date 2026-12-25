import { useEffect } from 'react';
import { MotionConfig, AnimatePresence, motion } from 'motion/react';
import { useAppStore } from './stores/appStore';
import { LandingPage } from './pages/LandingPage';
import { DashboardPage } from './pages/DashboardPage';
import { BoardPage } from './pages/BoardPage';
import { CommandPalette } from './components/CommandPalette';
import { AuthModal } from './components/AuthModal';
import { NotificationCenter } from './components/NotificationCenter';

function ToastStack() {
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);
  return (
    <div className="pointer-events-none fixed bottom-20 left-1/2 z-50 flex -translate-x-1/2 flex-col items-center gap-2">
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.button
            key={t.id}
            initial={{ opacity: 0, y: 12, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.95 }}
            onClick={() => dismissToast(t.id)}
            className={`pointer-events-auto rounded-xl border-2 border-[#171614] px-4 py-2 text-xs font-bold shadow-[4px_4px_0_#171614] ${
              t.tone === 'error'
                ? 'bg-[#FF5D47] text-[#FCF9F3]'
                : t.tone === 'success'
                  ? 'bg-[#C8F135] text-[#171614]'
                  : 'bg-[#FCF9F3] text-[#171614]'
            }`}
          >
            {t.text}
          </motion.button>
        ))}
      </AnimatePresence>
    </div>
  );
}

export function App() {
  const view = useAppStore((s) => s.view);
  const hydrate = useAppStore((s) => s.hydrate);

  useEffect(() => {
    hydrate();
    const onPop = () => hydrate();
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [hydrate]);

  return (
    <MotionConfig reducedMotion="user">
      {view.page === 'landing' && <LandingPage />}
      {view.page === 'dashboard' && <DashboardPage />}
      {view.page === 'board' && (
        <BoardPage
          boardId={view.boardId}
          shareToken={view.shareToken}
          focusObjectId={view.focusObjectId}
        />
      )}
      <CommandPalette />
      <AuthModal />
      <NotificationCenter />
      <ToastStack />
    </MotionConfig>
  );
}
