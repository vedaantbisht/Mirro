import { create } from 'zustand';
import { api, type UserInfo } from '../lib/api';

const TOKEN_KEY = 'mirro_auth_token';
const USER_KEY = 'mirro_auth_user';

export interface ToastMessage {
  id: string;
  tone: 'info' | 'success' | 'error';
  text: string;
}

export type AppView =
  | { page: 'landing' }
  | { page: 'dashboard' }
  | { page: 'board'; boardId: string; shareToken?: string; focusObjectId?: string };

interface AppState {
  token: string | null;
  user: UserInfo | null;
  view: AppView;
  authModalOpen: boolean;
  commandPaletteOpen: boolean;
  toasts: ToastMessage[];
  pendingAiCommand: { kind: 'cluster' | 'diagram' | 'summary' | 'questions'; ts: number } | null;

  hydrate: () => Promise<void>;
  setSession: (token: string, user: UserInfo) => void;
  logout: () => void;
  navigate: (view: AppView) => void;
  setAuthModalOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;
  queueAiCommand: (kind: 'cluster' | 'diagram' | 'summary' | 'questions') => void;
  clearAiCommand: () => void;
  pushToast: (text: string, tone?: ToastMessage['tone']) => void;
  dismissToast: (id: string) => void;
  startDemoAndEnter: (redirectBoard?: boolean) => Promise<void>;
}

function parseInitialView(): AppView {
  const path = window.location.pathname;
  const params = new URLSearchParams(window.location.search);
  const match = path.match(/^\/board\/([^/]+)/);
  if (match) {
    return {
      page: 'board',
      boardId: decodeURIComponent(match[1]),
      shareToken: params.get('token') ?? undefined,
    };
  }
  if (path === '/dashboard') return { page: 'dashboard' };
  return { page: 'landing' };
}

export const useAppStore = create<AppState>((set, get) => ({
  token: null,
  user: null,
  view: parseInitialView(),
  authModalOpen: false,
  commandPaletteOpen: false,
  toasts: [],
  pendingAiCommand: null,

  hydrate: async () => {
    const savedToken = localStorage.getItem(TOKEN_KEY);
    const savedUser = localStorage.getItem(USER_KEY);
    let user: UserInfo | null = null;
    if (savedUser) {
      try {
        user = JSON.parse(savedUser) as UserInfo;
      } catch {
        user = null;
      }
    }
    const view = parseInitialView();
    set({ token: savedToken, user, view });

    if (savedToken) {
      try {
        const response = await api.me(savedToken);
        if (get().token === savedToken) set({ user: response.user });
      } catch {
        // Stale token after DB reset; clear silently unless user is on share link
        if (get().token === savedToken && !('shareToken' in view && view.shareToken)) {
          localStorage.removeItem(TOKEN_KEY);
          localStorage.removeItem(USER_KEY);
          set({ token: null, user: null });
        }
      }
    }
  },

  setSession: (token, user) => {
    localStorage.setItem(TOKEN_KEY, token);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
    set({ token, user, authModalOpen: false });
  },

  logout: () => {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    window.history.pushState({}, '', '/');
    set({ token: null, user: null, view: { page: 'landing' } });
  },

  navigate: (view) => {
    let url = '/';
    if (view.page === 'dashboard') url = '/dashboard';
    else if (view.page === 'board') {
      url = `/board/${encodeURIComponent(view.boardId)}`;
      if (view.shareToken) url += `?token=${encodeURIComponent(view.shareToken)}`;
    }
    if (window.location.pathname + window.location.search !== url) {
      window.history.pushState({}, '', url);
    }
    set({ view });
  },

  setAuthModalOpen: (open) => set({ authModalOpen: open }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),

  queueAiCommand: (kind) => set({ pendingAiCommand: { kind, ts: Date.now() } }),
  clearAiCommand: () => set({ pendingAiCommand: null }),

  pushToast: (text, tone = 'info') => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set((s) => ({ toasts: [...s.toasts.slice(-3), { id, tone, text }] }));
    setTimeout(() => {
      get().dismissToast(id);
    }, 3600);
  },

  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),

  startDemoAndEnter: async (redirectBoard = false) => {
    try {
      const res = await api.startDemo();
      get().setSession(res.token, res.user);
      get().pushToast(`Welcome to MIRRO, ${res.user.name}!`, 'success');
      if (redirectBoard && res.defaultBoardId) {
        get().navigate({ page: 'board', boardId: res.defaultBoardId });
      } else {
        get().navigate({ page: 'dashboard' });
      }
    } catch (err) {
      get().pushToast(`Could not start studio: ${(err as Error).message}`, 'error');
    }
  },
}));
