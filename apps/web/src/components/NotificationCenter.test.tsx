import { afterEach, describe, expect, it, vi } from 'vitest';

describe('authenticated session hydration', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('restores a missing cached profile from a valid token', async () => {
    const storage = new Map<string, string>([['mirro_auth_token', 'valid-session-token']]);
    vi.stubGlobal('window', {
      location: { hostname: 'localhost', pathname: '/dashboard', search: '' },
      history: { pushState: vi.fn() },
    });
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          user: {
            id: 'user-1',
            name: 'Mention Target',
            email: 'target@example.test',
            color: '#2557FF',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const { useAppStore } = await import('../stores/appStore');
    await useAppStore.getState().hydrate();

    expect(useAppStore.getState().token).toBe('valid-session-token');
    expect(useAppStore.getState().user).toMatchObject({ id: 'user-1', name: 'Mention Target' });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/auth/me',
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: 'Bearer valid-session-token' }) })
    );
  });
});
