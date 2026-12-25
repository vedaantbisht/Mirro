import { useState } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { X, Sparkles, Loader2 } from 'lucide-react';
import { api } from '../lib/api';
import { useAppStore } from '../stores/appStore';

export function AuthModal() {
  const open = useAppStore((s) => s.authModalOpen);
  const setOpen = useAppStore((s) => s.setAuthModalOpen);
  const setSession = useAppStore((s) => s.setSession);
  const navigate = useAppStore((s) => s.navigate);
  const pushToast = useAppStore((s) => s.pushToast);
  const startDemoAndEnter = useAppStore((s) => s.startDemoAndEnter);

  const [tab, setTab] = useState<'login' | 'register'>('register');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      if (tab === 'register') {
        const res = await api.register({ name, email, password });
        setSession(res.token, res.user);
        pushToast(`Studio created for ${res.user.name}!`, 'success');
        navigate({ page: 'dashboard' });
      } else {
        const res = await api.login({ email, password });
        setSession(res.token, res.user);
        pushToast(`Welcome back, ${res.user.name}`, 'success');
        navigate({ page: 'dashboard' });
      }
    } catch (err) {
      pushToast((err as Error).message, 'error');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onClick={() => setOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#171614]/50 px-4 backdrop-blur-[2px]"
        >
          <motion.div
            initial={{ scale: 0.94, opacity: 0, y: 12 }}
            animate={{ scale: 1, opacity: 1, y: 0 }}
            exit={{ scale: 0.96, opacity: 0 }}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border-2 border-[#171614] bg-[#FCF9F3] p-6 shadow-[8px_8px_0_#171614]"
          >
            <div className="mb-4 flex items-center justify-between">
              <div>
                <h2 className="font-display text-2xl font-bold">Enter the Studio</h2>
                <p className="text-xs text-[#59554C]">Sign in or jump right into a live workspace.</p>
              </div>
              <button
                onClick={() => setOpen(false)}
                className="rounded-lg p-1.5 hover:bg-[#EFE9DD]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <button
              onClick={() => {
                setOpen(false);
                startDemoAndEnter(false);
              }}
              className="studio-btn-accent mb-4 flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-bold"
            >
              <Sparkles className="h-4 w-4" />
              Launch Instant Demo Studio
            </button>

            <div className="relative my-4 text-center">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-[#171614]/15" />
              </div>
              <span className="font-mono-tech relative bg-[#FCF9F3] px-3 text-[10px] font-semibold text-[#59554C] uppercase">
                or use email
              </span>
            </div>

            <div className="mb-4 grid grid-cols-2 gap-1 rounded-xl bg-[#EFE9DD] p-1">
              {(['register', 'login'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={`rounded-lg py-1.5 text-xs font-bold capitalize transition ${
                    tab === t ? 'bg-[#171614] text-[#FCF9F3]' : 'text-[#59554C]'
                  }`}
                >
                  {t === 'register' ? 'Create Account' : 'Sign In'}
                </button>
              ))}
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              {tab === 'register' && (
                <input
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Your name"
                  className="w-full rounded-xl border border-[#171614]/25 bg-[#F7F3EB] px-3.5 py-2.5 text-sm outline-none focus:border-[#2557FF]"
                />
              )}
              <input
                required
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@studio.com"
                className="w-full rounded-xl border border-[#171614]/25 bg-[#F7F3EB] px-3.5 py-2.5 text-sm outline-none focus:border-[#2557FF]"
              />
              <input
                required
                type="password"
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (6+ chars)"
                className="w-full rounded-xl border border-[#171614]/25 bg-[#F7F3EB] px-3.5 py-2.5 text-sm outline-none focus:border-[#2557FF]"
              />
              <button
                type="submit"
                disabled={loading}
                className="studio-btn-primary flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-sm font-bold disabled:opacity-50"
              >
                {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                {tab === 'register' ? 'Create Studio Account' : 'Sign In'}
              </button>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
