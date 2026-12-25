import type { BoardComment, BoardObject, BoardRole, Notification } from '@mirro/shared';
import { resolveFrontendUrls } from './runtimeConfig';

const frontendUrls = resolveFrontendUrls(
  import.meta.env.VITE_API_URL,
  import.meta.env.VITE_WS_URL,
  window.location.hostname,
  import.meta.env.PROD
);
export const API_BASE = frontendUrls.apiBase;
export const WS_BASE = frontendUrls.wsBase;

export interface UserInfo {
  id: string;
  name: string;
  email?: string;
  color: string;
}

export interface BoardListItem {
  id: string;
  workspaceId: string;
  title: string;
  description: string;
  ownerId: string;
  accentColor: string;
  createdAt: string;
  updatedAt: string;
  role: BoardRole;
  objectCount: number;
  previewObjects: BoardObject[];
  members: Array<{ id: string; name: string; color: string; role: BoardRole }>;
}

export interface BoardCollaborator {
  id: string;
  name: string;
  email?: string;
  color: string;
  role: BoardRole;
}

export interface SnapshotItem {
  id: string;
  label: string;
  objectCount: number;
  createdBy: string;
  createdAt: string;
}

export interface AiJobItem {
  id: string;
  boardId: string;
  kind: 'cluster' | 'diagram' | 'summary';
  status: 'queued' | 'processing' | 'completed' | 'failed';
  input: Record<string, unknown>;
  result: Record<string, unknown> | null;
  error: string | null;
  applied: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityItem {
  id: string;
  boardId: string;
  boardTitle?: string;
  userName: string;
  action: string;
  summary: string;
  createdAt: string;
}

async function request<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { error?: string };
      if (errBody?.error) message = errBody.error;
    } catch {
      // ignore json parse failure
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  health: () => request<{ status: string; database: string; aiProvider: string }>('/api/health'),

  register: (body: { name: string; email: string; password: string }) =>
    request<{ token: string; user: UserInfo; defaultBoardId: string; defaultWorkspaceId: string }>(
      '/api/auth/register',
      { method: 'POST', body: JSON.stringify(body) }
    ),

  login: (body: { email: string; password: string }) =>
    request<{ token: string; user: UserInfo }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  startDemo: (name?: string) =>
    request<{ token: string; user: UserInfo; defaultBoardId: string; defaultWorkspaceId: string }>(
      '/api/auth/demo',
      { method: 'POST', body: JSON.stringify({ name }) }
    ),

  me: (token: string) => request<{ user: UserInfo }>('/api/auth/me', { token }),

  listWorkspaces: (token: string) =>
    request<{ workspaces: Array<{ id: string; name: string; slug: string }> }>('/api/workspaces', {
      token,
    }),

  createWorkspace: (token: string, name: string) =>
    request<{ workspace: { id: string; name: string; slug: string } }>('/api/workspaces', {
      method: 'POST',
      token,
      body: JSON.stringify({ name }),
    }),

  listBoards: (token: string) => request<{ boards: BoardListItem[] }>('/api/boards', { token }),

  createBoard: (
    token: string,
    body: {
      title: string;
      description?: string;
      accentColor?: string;
      workspaceId?: string;
      template?: 'blank' | 'brainstorm' | 'product-sprint' | 'architecture';
    }
  ) =>
    request<{ board: BoardListItem }>('/api/boards', {
      method: 'POST',
      token,
      body: JSON.stringify(body),
    }),

  getBoard: (token: string, boardId: string) =>
    request<{
      board: { id: string; title: string; description: string; accentColor: string; ownerId: string };
      role: BoardRole;
      objects: BoardObject[];
      comments: BoardComment[];
      members: BoardCollaborator[];
    }>(`/api/boards/${encodeURIComponent(boardId)}`, { token }),

  updateBoard: (
    token: string,
    boardId: string,
    body: { title?: string; description?: string; accentColor?: string }
  ) =>
    request<{ board: { id: string; title: string } }>(
      `/api/boards/${encodeURIComponent(boardId)}`,
      { method: 'PATCH', token, body: JSON.stringify(body) }
    ),

  deleteBoard: (token: string, boardId: string) =>
    request<{ deleted: boolean }>(`/api/boards/${encodeURIComponent(boardId)}`, {
      method: 'DELETE',
      token,
    }),

  createShareLink: (token: string, boardId: string, role: BoardRole) =>
    request<{ role: BoardRole; token: string; path: string }>(
      `/api/boards/${encodeURIComponent(boardId)}/share-links`,
      { method: 'POST', token, body: JSON.stringify({ role }) }
    ),

  inviteMember: (token: string, boardId: string, email: string, role: BoardRole) =>
    request<{ member?: { name: string; email: string; role: BoardRole }; shareToken?: string; invitedByLink?: boolean }>(
      `/api/boards/${encodeURIComponent(boardId)}/members`,
      { method: 'POST', token, body: JSON.stringify({ email, role }) }
    ),

  getActivity: (token: string) =>
    request<{ activity: ActivityItem[] }>('/api/activity', { token }),

  search: (token: string, q: string) =>
    request<{
      boards: Array<{ id: string; title: string; description: string; accentColor: string }>;
      objects: Array<{
        boardId: string;
        boardTitle: string;
        id: string;
        type: string;
        text: string;
        color: string;
        x: number;
        y: number;
      }>;
    }>(`/api/search?q=${encodeURIComponent(q)}`, { token }),

  postComment: (
    token: string,
    boardId: string,
    body: {
      text: string;
      objectId?: string | null;
      parentId?: string | null;
      mentionedUserIds?: string[];
    },
    idempotencyKey: string
  ) =>
    request<{ comment: BoardComment }>(
      `/api/boards/${encodeURIComponent(boardId)}/comments`,
        {
          method: 'POST',
          token,
          headers: { 'Idempotency-Key': idempotencyKey },
          body: JSON.stringify(body),
        }
    ),

  resolveComment: (token: string, boardId: string, commentId: string, resolved: boolean) =>
    request<{ id: string; resolved: boolean }>(
      `/api/boards/${encodeURIComponent(boardId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'PATCH', token, body: JSON.stringify({ resolved }) }
    ),

  listNotifications: (token: string) =>
    request<{ notifications: Notification[] }>('/api/notifications', { token }),

  markNotificationRead: (token: string, notificationId: string) =>
    request<{ id: string; readAt: string }>(
      `/api/notifications/${encodeURIComponent(notificationId)}/read`,
      { method: 'PATCH', token }
    ),

  listSnapshots: (token: string, boardId: string) =>
    request<{ snapshots: SnapshotItem[] }>(
      `/api/boards/${encodeURIComponent(boardId)}/snapshots`,
      { token }
    ),

  createSnapshot: (token: string, boardId: string, label?: string) =>
    request<{ snapshot: SnapshotItem }>(
      `/api/boards/${encodeURIComponent(boardId)}/snapshots`,
      { method: 'POST', token, body: JSON.stringify({ label }) }
    ),

  restoreSnapshot: (token: string, boardId: string, snapshotId: string) =>
    request<{ restored: boolean; diff: { added: number; updated: number; removed: number } }>(
      `/api/boards/${encodeURIComponent(boardId)}/snapshots/${encodeURIComponent(snapshotId)}/restore`,
      { method: 'POST', token }
    ),

  triggerCluster: (token: string, boardId: string, objectIds: string[]) =>
    request<{ jobId: string; status: string }>(
      `/api/boards/${encodeURIComponent(boardId)}/ai/cluster`,
      { method: 'POST', token, body: JSON.stringify({ objectIds }) }
    ),

  triggerDiagram: (token: string, boardId: string, prompt: string) =>
    request<{ jobId: string; status: string }>(
      `/api/boards/${encodeURIComponent(boardId)}/ai/diagram`,
      { method: 'POST', token, body: JSON.stringify({ prompt }) }
    ),

  triggerSummary: (token: string, boardId: string) =>
    request<{ jobId: string; status: string }>(
      `/api/boards/${encodeURIComponent(boardId)}/ai/summary`,
      { method: 'POST', token, body: JSON.stringify({}) }
    ),

  listAiJobs: (token: string, boardId: string) =>
    request<{ jobs: AiJobItem[] }>(`/api/boards/${encodeURIComponent(boardId)}/ai/jobs`, {
      token,
    }),

  getAiJob: (token: string, boardId: string, jobId: string) =>
    request<{ job: AiJobItem }>(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}`,
      { token }
    ),

  applyAiJob: (token: string, boardId: string, jobId: string) =>
    request<{
      applied: boolean;
      kind: string;
      createdIds?: string[];
      frameIds?: string[];
      movedIds?: string[];
      undo?: { before: BoardObject[]; after: BoardObject[] };
    }>(
      `/api/boards/${encodeURIComponent(boardId)}/ai/jobs/${encodeURIComponent(jobId)}/apply`,
      { method: 'POST', token, body: JSON.stringify({}) }
    ),
};
