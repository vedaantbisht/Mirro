import { useCallback, useEffect, useState } from 'react';
import { ArrowUpRight, Bell, X } from 'lucide-react';
import type { Notification } from '@mirro/shared';
import { api } from '../lib/api';
import { useAppStore } from '../stores/appStore';

export function NotificationCenter() {
  const token = useAppStore((state) => state.token);
  const user = useAppStore((state) => state.user);
  const navigate = useAppStore((state) => state.navigate);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!token || !user) return;
    try {
      const response = await api.listNotifications(token);
      setNotifications(response.notifications);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [token, user]);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 15000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const openNotification = async (notification: Notification) => {
    if (!token) return;
    try {
      if (!notification.readAt) {
        const result = await api.markNotificationRead(token, notification.id);
        setNotifications((current) =>
          current.map((item) => (item.id === result.id ? { ...item, readAt: result.readAt } : item))
        );
      }
      setOpen(false);
      navigate({
        page: 'board',
        boardId: notification.boardId,
        focusObjectId: notification.objectId ?? undefined,
      });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  if (!token || !user) return null;

  const unreadCount = notifications.filter((notification) => !notification.readAt).length;

  return (
    <div className="fixed bottom-5 right-5 z-[60]">
      {open && (
        <section className="mb-2 w-80 max-w-[calc(100vw-2.5rem)] overflow-hidden rounded-xl border-2 border-[#171614] bg-[#FCF9F3] shadow-[4px_4px_0_#171614]">
          <header className="flex items-center justify-between border-b border-[#171614]/15 px-3 py-2">
            <h2 className="text-xs font-bold">Notifications</h2>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Close notifications"
              className="rounded-md p-1 hover:bg-[#171614]/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </header>
          {error && <p className="px-3 py-2 text-[10px] text-[#B42318]">{error}</p>}
          <div className="max-h-80 overflow-y-auto">
            {notifications.length === 0 ? (
              <p className="px-3 py-5 text-center text-xs text-[#59554C]">No notifications yet.</p>
            ) : (
              notifications.map((notification) => (
                <button
                  type="button"
                  key={notification.id}
                  onClick={() => void openNotification(notification)}
                  className={`w-full border-b border-[#171614]/10 px-3 py-2.5 text-left hover:bg-[#EFE9DD] ${
                    notification.readAt ? 'bg-[#FCF9F3]' : 'bg-[#FFE66D]/30'
                  }`}
                >
                  <span className="flex items-center gap-1 text-[11px] font-bold">
                    {notification.actorName} mentioned you in {notification.boardTitle}
                    <ArrowUpRight className="h-3 w-3 shrink-0" />
                  </span>
                  <span className="mt-1 block truncate text-[10px] text-[#59554C]">
                    {notification.preview}
                  </span>
                  <span className="mt-1 block text-[9px] text-[#777168]">
                    {new Date(notification.createdAt).toLocaleString()}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
      )}
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-label={`Notifications${unreadCount ? `, ${unreadCount} unread` : ''}`}
        className="relative flex h-11 w-11 items-center justify-center rounded-full border-2 border-[#171614] bg-[#C8F135] text-[#171614] shadow-[3px_3px_0_#171614] hover:brightness-95"
      >
        <Bell className="h-4 w-4" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full border border-[#FCF9F3] bg-[#FF5D47] px-1 text-[9px] font-bold text-white">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
    </div>
  );
}
