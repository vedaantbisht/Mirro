import './loadEnv.js';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { desc, eq, inArray, and } from 'drizzle-orm';
import {
  COLLABORATOR_COLORS,
  ClusterRequestSchema,
  ClusterResultSchema,
  CreateBoardObjectSchema,
  CreateBoardSchema,
  CreateCommentSchema,
  CreateSnapshotSchema,
  CreateWorkspaceSchema,
  DiagramRequestSchema,
  DiagramResultSchema,
  InviteMemberSchema,
  LoginSchema,
  RegisterSchema,
  SummaryResultSchema,
  UpdateBoardObjectSchema,
  UpdateBoardSchema,
  canComment,
  canEdit,
  canManage,
  type BoardRole,
} from '@mirro/shared';
import {
  addComment,
  applyClustersToDoc,
  applyDiagramToDoc,
  createObject,
  deleteObject,
  generateId,
  getObject,
  listComments,
  listObjects,
  resolveComment,
  seedBoardTemplate,
  updateObject,
} from '@mirro/board-model';
import { config, isCorsOriginAllowed } from './config.js';
import { db, ensureDatabaseSchema, pool } from './database/client.js';
import {
  activityLogs,
  aiJobs,
  boardAccessTokens,
  boardMembers,
  boards,
  notifications,
  users,
  workspaceMembers,
  workspaces,
} from './database/schema.js';
import {
  extractBearerToken,
  generateOpaqueToken,
  hashPassword,
  hashToken,
  safeEqual,
  signJwt,
  verifyPassword,
  type AuthPrincipal,
} from './auth/security.js';
import { getBoardRole, resolvePrincipal } from './auth/permissions.js';
import { docManager } from './services/docManager.js';
import { enqueueAiJob } from './services/aiQueue.js';
import {
  dispatchPendingNotifications,
  startNotificationOutboxWorker,
} from './services/notificationOutbox.js';
import {
  startBoardUpdatePublisher,
  startBoardUpdateSubscriber,
} from './services/boardUpdatePropagation.js';
import { createCollaborationServer } from './collaboration/hocuspocus.js';

async function logActivity(
  boardId: string,
  userId: string,
  userName: string,
  action: string,
  summary: string
) {
  try {
    await db.insert(activityLogs).values({
      id: generateId('act'),
      boardId,
      userId,
      userName,
      action,
      summary,
    });
  } catch (err) {
    console.warn('[activity] failed to log:', (err as Error).message);
  }
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 48) || 'studio';
}

async function requireAuth(
  req: FastifyRequest,
  reply: FastifyReply
): Promise<AuthPrincipal | null> {
  const token = extractBearerToken(req.headers.authorization);
  const principal = await resolvePrincipal(token);
  if (!principal) {
    reply.code(401).send({ error: 'Unauthorized: missing or invalid bearer token' });
    return null;
  }
  return principal;
}

async function requireBoardAccess(
  req: FastifyRequest,
  reply: FastifyReply,
  boardId: string,
  minCheck: (role: BoardRole) => boolean = () => true
): Promise<{ principal: AuthPrincipal; role: BoardRole } | null> {
  const principal = await requireAuth(req, reply);
  if (!principal) return null;

  const role = await getBoardRole(principal, boardId);
  if (!role) {
    // Check if board exists to distinguish 403 vs 404 for normal users;
    // for scoped board tokens always 403 if wrong board.
    if (principal.kind === 'board_token') {
      reply.code(403).send({ error: 'Forbidden: token not authorized for this board' });
      return null;
    }
    const existing = await db.select({ id: boards.id }).from(boards).where(eq(boards.id, boardId)).limit(1);
    if (existing.length === 0) {
      reply.code(404).send({ error: 'Board not found' });
      return null;
    }
    reply.code(403).send({ error: 'Forbidden: insufficient permissions for this board' });
    return null;
  }

  if (!minCheck(role)) {
    reply.code(403).send({ error: `Forbidden: role ${role} cannot perform this action` });
    return null;
  }

  return { principal, role };
}

async function listBoardCollaborators(boardId: string, ownerId: string) {
  const [ownerRows, memberRows] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, email: users.email, color: users.avatarColor })
      .from(users)
      .where(eq(users.id, ownerId))
      .limit(1),
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        color: users.avatarColor,
        role: boardMembers.role,
      })
      .from(boardMembers)
      .innerJoin(users, eq(users.id, boardMembers.userId))
      .where(eq(boardMembers.boardId, boardId)),
  ]);
  const owner =
    ownerRows.length > 0
      ? [{ ...ownerRows[0], role: 'OWNER' as BoardRole }]
      : [];
  return [...owner, ...memberRows.filter((member) => member.id !== ownerId)];
}

export async function buildApp() {
  const app = Fastify({ logger: false });

  await app.register(cors, {
    origin: (origin, callback) => {
      callback(
        null,
        origin && isCorsOriginAllowed(origin, config.corsOrigins) ? origin : false
      );
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  });

  // Health check
  app.get('/api/health', async () => {
    let dbOk = false;
    try {
      await pool.query('SELECT 1');
      dbOk = true;
    } catch {
      dbOk = false;
    }
    return {
      status: dbOk ? 'ok' : 'degraded',
      database: dbOk ? 'up' : 'down',
      evalApiEnabled: config.enableEvalApi,
      aiProvider: config.aiProvider,
      hocuspocusPort: config.hocuspocusPort,
    };
  });

  // -------------------------------------------------------
  // AUTH ROUTES
  // -------------------------------------------------------
  app.post('/api/auth/register', async (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid input', details: parsed.error.flatten() });
    }
    const { name, email, password } = parsed.data;
    const normalizedEmail = email.toLowerCase();

    const existing = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);
    if (existing.length > 0) {
      return reply.code(409).send({ error: 'An account with this email already exists' });
    }

    const userId = generateId('usr');
    const color = COLLABORATOR_COLORS[Math.floor(Math.random() * COLLABORATOR_COLORS.length)];
    await db.insert(users).values({
      id: userId,
      email: normalizedEmail,
      name,
      avatarColor: color,
      passwordHash: hashPassword(password),
      isDemo: false,
    });

    // Create default studio workspace + starter brainstorm board
    const wsId = generateId('ws');
    await db.insert(workspaces).values({
      id: wsId,
      name: `${name.split(' ')[0]}'s Studio`,
      slug: slugify(`${name}-studio`),
      ownerId: userId,
    });
    await db.insert(workspaceMembers).values({ workspaceId: wsId, userId, role: 'OWNER' });

    const starterBoardId = generateId('brd');
    await db.insert(boards).values({
      id: starterBoardId,
      workspaceId: wsId,
      title: 'Welcome Studio Brainstorm',
      description: 'Drag sticky notes, invite a teammate, or open AI Studio to cluster ideas.',
      ownerId: userId,
      accentColor: '#C8F135',
    });
    await db.insert(boardMembers).values({ boardId: starterBoardId, userId, role: 'OWNER' });

    await docManager.mutate(starterBoardId, (doc) =>
      seedBoardTemplate(doc, 'brainstorm', userId)
    );
    await docManager.createSnapshot(starterBoardId, 'Initial studio board', userId);

    const token = signJwt({ sub: userId, email: normalizedEmail, name, color });
    return reply.code(201).send({
      token,
      user: { id: userId, name, email: normalizedEmail, color },
      defaultBoardId: starterBoardId,
      defaultWorkspaceId: wsId,
    });
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid credentials payload' });
    }
    const normalizedEmail = parsed.data.email.toLowerCase();
    const rows = await db.select().from(users).where(eq(users.email, normalizedEmail)).limit(1);
    if (rows.length === 0 || !verifyPassword(parsed.data.password, rows[0].passwordHash)) {
      return reply.code(401).send({ error: 'Invalid email or password' });
    }
    const user = rows[0];
    const token = signJwt({
      sub: user.id,
      email: user.email,
      name: user.name,
      color: user.avatarColor,
    });
    return {
      token,
      user: { id: user.id, name: user.name, email: user.email, color: user.avatarColor },
    };
  });

  app.post('/api/auth/demo', async (req, reply) => {
    const body = (req.body ?? {}) as { name?: string };
    const guestName =
      typeof body.name === 'string' && body.name.trim().length > 0
        ? body.name.trim().slice(0, 50)
        : `Studio Guest ${Math.floor(100 + Math.random() * 899)}`;
    const userId = generateId('usr');
    const email = `${userId}@demo.mirro.local`;
    const color = COLLABORATOR_COLORS[Math.floor(Math.random() * COLLABORATOR_COLORS.length)];
    await db.insert(users).values({
      id: userId,
      email,
      name: guestName,
      avatarColor: color,
      passwordHash: hashPassword(generateOpaqueToken('pwd')),
      isDemo: true,
    });

    const wsId = generateId('ws');
    await db.insert(workspaces).values({
      id: wsId,
      name: 'Living Workspace',
      slug: slugify(`living-workspace-${userId.slice(-4)}`),
      ownerId: userId,
    });
    await db.insert(workspaceMembers).values({ workspaceId: wsId, userId, role: 'OWNER' });

    const b1 = generateId('brd');
    const b2 = generateId('brd');
    await db.insert(boards).values([
      {
        id: b1,
        workspaceId: wsId,
        title: 'Product Brainstorm',
        description: 'Sticky-note research wall ready for AI clustering and live cursors.',
        ownerId: userId,
        accentColor: '#C8F135',
      },
      {
        id: b2,
        workspaceId: wsId,
        title: 'MIRRO System Architecture',
        description: 'Real-time Yjs sync, PostgreSQL persistence, and BullMQ AI worker.',
        ownerId: userId,
        accentColor: '#2557FF',
      },
    ]);
    await db.insert(boardMembers).values([
      { boardId: b1, userId, role: 'OWNER' },
      { boardId: b2, userId, role: 'OWNER' },
    ]);

    await docManager.mutate(b1, (doc) => seedBoardTemplate(doc, 'brainstorm', userId));
    await docManager.createSnapshot(b1, 'Initial brainstorm', userId);

    await docManager.mutate(b2, (doc) => seedBoardTemplate(doc, 'architecture', userId));
    await docManager.createSnapshot(b2, 'Initial architecture diagram', userId);

    await logActivity(b1, userId, guestName, 'created', 'Created Product Brainstorm board');
    await logActivity(b2, userId, guestName, 'created', 'Seeded MIRRO System Architecture');

    const token = signJwt({ sub: userId, email, name: guestName, color });
    return reply.code(201).send({
      token,
      user: { id: userId, name: guestName, email, color },
      defaultBoardId: b1,
      defaultWorkspaceId: wsId,
    });
  });

  app.get('/api/auth/me', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;
    if (principal.kind !== 'user') {
      return reply.code(403).send({ error: 'A user account is required' });
    }
    return {
      user: {
        id: principal.userId,
        name: principal.name,
        email: principal.email,
        color: principal.color,
      },
    };
  });

  // -------------------------------------------------------
  // EVALUATION API (mandatory; disabled returns 404)
  // -------------------------------------------------------
  app.post('/api/eval/session', async (_req, reply) => {
    if (!config.enableEvalApi) {
      return reply.code(404).send({ error: 'Not Found' });
    }

    // Ensure a dedicated eval system owner exists
    const evalOwnerId = 'usr_eval_system';
    const existingOwner = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, evalOwnerId))
      .limit(1);

    if (existingOwner.length === 0) {
      await db
        .insert(users)
        .values({
          id: evalOwnerId,
          email: 'eval-system@mirro.local',
          name: 'Eval System',
          avatarColor: '#171614',
          passwordHash: hashPassword(generateOpaqueToken('sys')),
          isDemo: true,
        })
        .onConflictDoNothing();
    }

    const evalWsId = 'ws_eval_system';
    const existingWs = await db
      .select({ id: workspaces.id })
      .from(workspaces)
      .where(eq(workspaces.id, evalWsId))
      .limit(1);
    if (existingWs.length === 0) {
      await db
        .insert(workspaces)
        .values({
          id: evalWsId,
          name: 'Evaluation Workspace',
          slug: 'eval-workspace',
          ownerId: evalOwnerId,
        })
        .onConflictDoNothing();
    }

    const boardId = generateId('brd');
    await db.insert(boards).values({
      id: boardId,
      workspaceId: evalWsId,
      title: `Eval Board ${boardId.slice(-6)}`,
      description: 'Automated evaluation session board',
      ownerId: evalOwnerId,
      accentColor: '#2557FF',
      isEval: true,
    });

    const ownerToken = generateOpaqueToken('eval_owner');
    const editorToken = generateOpaqueToken('eval_editor');
    const commenterToken = generateOpaqueToken('eval_commenter');
    const viewerToken = generateOpaqueToken('eval_viewer');

    await db.insert(boardAccessTokens).values([
      {
        id: generateId('tok'),
        boardId,
        tokenHash: hashToken(ownerToken),
        role: 'OWNER',
        label: 'eval-owner',
        isEval: true,
      },
      {
        id: generateId('tok'),
        boardId,
        tokenHash: hashToken(editorToken),
        role: 'EDITOR',
        label: 'eval-editor',
        isEval: true,
      },
      {
        id: generateId('tok'),
        boardId,
        tokenHash: hashToken(commenterToken),
        role: 'COMMENTER',
        label: 'eval-commenter',
        isEval: true,
      },
      {
        id: generateId('tok'),
        boardId,
        tokenHash: hashToken(viewerToken),
        role: 'VIEWER',
        label: 'eval-viewer',
        isEval: true,
      },
    ]);

    return reply.code(201).send({
      board_id: boardId,
      owner_token: ownerToken,
      editor_token: editorToken,
      commenter_token: commenterToken,
      viewer_token: viewerToken,
    });
  });

  // -------------------------------------------------------
  // WORKSPACES & BOARDS
  // -------------------------------------------------------
  app.get('/api/workspaces', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;
    if (principal.kind !== 'user') {
      return reply.code(403).send({ error: 'Board token cannot list workspaces' });
    }

    const memberships = await db
      .select({ workspaceId: workspaceMembers.workspaceId, role: workspaceMembers.role })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, principal.userId));

    const wsIds = memberships.map((m) => m.workspaceId);
    if (wsIds.length === 0) return { workspaces: [] };

    const list = await db
      .select()
      .from(workspaces)
      .where(inArray(workspaces.id, wsIds))
      .orderBy(desc(workspaces.createdAt));

    return { workspaces: list };
  });

  app.post('/api/workspaces', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;
    if (principal.kind !== 'user') {
      return reply.code(403).send({ error: 'Board token cannot create workspaces' });
    }
    const parsed = CreateWorkspaceSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid workspace input' });
    }

    const wsId = generateId('ws');
    const [ws] = await db
      .insert(workspaces)
      .values({
        id: wsId,
        name: parsed.data.name,
        slug: slugify(parsed.data.name),
        ownerId: principal.userId,
      })
      .returning();

    await db.insert(workspaceMembers).values({
      workspaceId: wsId,
      userId: principal.userId,
      role: 'OWNER',
    });

    return reply.code(201).send({ workspace: ws });
  });

  app.get('/api/boards', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;
    if (principal.kind !== 'user') {
      return reply.code(403).send({ error: 'Board token cannot list all boards' });
    }

    const memberRows = await db
      .select({ boardId: boardMembers.boardId, role: boardMembers.role })
      .from(boardMembers)
      .where(eq(boardMembers.userId, principal.userId));

    const roleByBoard = new Map(memberRows.map((r) => [r.boardId, r.role]));
    const ownedRows = await db
      .select()
      .from(boards)
      .where(and(eq(boards.ownerId, principal.userId), eq(boards.isEval, false)))
      .orderBy(desc(boards.updatedAt));

    const memberBoardIds = memberRows
      .map((r) => r.boardId)
      .filter((id) => !ownedRows.some((o) => o.id === id));

    const sharedRows =
      memberBoardIds.length > 0
        ? await db
            .select()
            .from(boards)
            .where(and(inArray(boards.id, memberBoardIds), eq(boards.isEval, false)))
            .orderBy(desc(boards.updatedAt))
        : [];

    const allBoards = [...ownedRows, ...sharedRows].sort(
      (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    );

    const enriched = await Promise.all(
      allBoards.map(async (b) => {
        const objects = await docManager.read(b.id, listObjects);
        const members = await db
          .select({
            id: users.id,
            name: users.name,
            color: users.avatarColor,
            role: boardMembers.role,
          })
          .from(boardMembers)
          .innerJoin(users, eq(users.id, boardMembers.userId))
          .where(eq(boardMembers.boardId, b.id));

        return {
          ...b,
          role: b.ownerId === principal.userId ? 'OWNER' : (roleByBoard.get(b.id) ?? 'VIEWER'),
          objectCount: objects.length,
          previewObjects: objects.slice(0, 24),
          members,
        };
      })
    );

    return { boards: enriched };
  });

  app.post('/api/boards', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;
    if (principal.kind !== 'user') {
      return reply.code(403).send({ error: 'Board token cannot create boards' });
    }
    const parsed = CreateBoardSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid board input', details: parsed.error.flatten() });
    }

    let workspaceId = parsed.data.workspaceId;
    if (!workspaceId) {
      const wsRows = await db
        .select({ workspaceId: workspaceMembers.workspaceId })
        .from(workspaceMembers)
        .where(eq(workspaceMembers.userId, principal.userId))
        .limit(1);
      if (wsRows.length > 0) {
        workspaceId = wsRows[0].workspaceId;
      } else {
        workspaceId = generateId('ws');
        await db.insert(workspaces).values({
          id: workspaceId,
          name: 'Living Workspace',
          slug: slugify(`workspace-${principal.userId.slice(-4)}`),
          ownerId: principal.userId,
        });
        await db.insert(workspaceMembers).values({
          workspaceId,
          userId: principal.userId,
          role: 'OWNER',
        });
      }
    }

    const boardId = generateId('brd');
    const [board] = await db
      .insert(boards)
      .values({
        id: boardId,
        workspaceId,
        title: parsed.data.title,
        description: parsed.data.description ?? '',
        ownerId: principal.userId,
        accentColor: parsed.data.accentColor ?? '#C8F135',
      })
      .returning();

    await db.insert(boardMembers).values({
      boardId,
      userId: principal.userId,
      role: 'OWNER',
    });

    const template = parsed.data.template;
    if (template && template !== 'blank') {
      await docManager.mutate(boardId, (doc) =>
        seedBoardTemplate(doc, template, principal.userId)
      );
    }
    await docManager.createSnapshot(boardId, 'Board created', principal.userId);
    await logActivity(boardId, principal.userId, principal.name, 'created', `Created "${board.title}"`);

    return reply.code(201).send({ board: { ...board, role: 'OWNER' } });
  });

  app.get('/api/boards/:board_id', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const rows = await db.select().from(boards).where(eq(boards.id, board_id)).limit(1);
    if (rows.length === 0) return reply.code(404).send({ error: 'Board not found' });

    const { objects, comments } = await docManager.read(board_id, (doc) => ({
      objects: listObjects(doc),
      comments: listComments(doc),
    }));
    const members = await listBoardCollaborators(board_id, rows[0].ownerId);

    return {
      board: rows[0],
      role: auth.role,
      objects,
      comments,
      members,
    };
  });

  app.patch('/api/boards/:board_id', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const parsed = UpdateBoardSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid board update' });
    }

    const [updated] = await db
      .update(boards)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(eq(boards.id, board_id))
      .returning();

    return { board: updated };
  });

  app.delete('/api/boards/:board_id', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canManage);
    if (!auth) return;

    await docManager.evict(board_id);
    await db.delete(boards).where(eq(boards.id, board_id));
    return { deleted: true };
  });

  app.post('/api/boards/:board_id/members', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canManage);
    if (!auth) return;

    const parsed = InviteMemberSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid member input' });
    }

    const found = await db
      .select()
      .from(users)
      .where(eq(users.email, parsed.data.email.toLowerCase()))
      .limit(1);

    if (found.length === 0) {
      // Create a share token instead so invite links work even before signup!
      const rawToken = generateOpaqueToken('share');
      await db.insert(boardAccessTokens).values({
        id: generateId('tok'),
        boardId: board_id,
        tokenHash: hashToken(rawToken),
        role: parsed.data.role,
        label: `share:${parsed.data.email}`,
        isEval: false,
      });
      return reply.code(201).send({
        invitedByLink: true,
        role: parsed.data.role,
        shareToken: rawToken,
      });
    }

    const targetUser = found[0];
    await db
      .insert(boardMembers)
      .values({ boardId: board_id, userId: targetUser.id, role: parsed.data.role })
      .onConflictDoUpdate({
        target: [boardMembers.boardId, boardMembers.userId],
        set: { role: parsed.data.role },
      });

    await logActivity(
      board_id,
      auth.principal.userId,
      auth.principal.name,
      'member',
      `Granted ${parsed.data.role} to ${targetUser.name}`
    );

    return reply.code(201).send({
      member: {
        id: targetUser.id,
        name: targetUser.name,
        email: targetUser.email,
        color: targetUser.avatarColor,
        role: parsed.data.role,
      },
    });
  });

  app.post('/api/boards/:board_id/share-links', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canManage);
    if (!auth) return;

    const body = (req.body ?? {}) as { role?: BoardRole; label?: string };
    const role: BoardRole =
      body.role === 'EDITOR' || body.role === 'COMMENTER' || body.role === 'VIEWER'
        ? body.role
        : 'EDITOR';

    const rawToken = generateOpaqueToken('share');
    await db.insert(boardAccessTokens).values({
      id: generateId('tok'),
      boardId: board_id,
      tokenHash: hashToken(rawToken),
      role,
      label: body.label?.slice(0, 80) ?? `share-${role.toLowerCase()}`,
      isEval: false,
    });

    return reply.code(201).send({
      role,
      token: rawToken,
      path: `/board/${board_id}?token=${encodeURIComponent(rawToken)}`,
    });
  });

  app.get('/api/boards/:board_id/activity', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const rows = await db
      .select()
      .from(activityLogs)
      .where(eq(activityLogs.boardId, board_id))
      .orderBy(desc(activityLogs.createdAt))
      .limit(30);

    return { activity: rows };
  });

  app.get('/api/activity', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal || principal.kind !== 'user') return reply.code(401).send({ error: 'Unauthorized' });

    const memberRows = await db
      .select({ boardId: boardMembers.boardId })
      .from(boardMembers)
      .where(eq(boardMembers.userId, principal.userId));
    const boardIds = memberRows.map((m) => m.boardId);
    if (boardIds.length === 0) return { activity: [] };

    const rows = await db
      .select({
        id: activityLogs.id,
        boardId: activityLogs.boardId,
        boardTitle: boards.title,
        userName: activityLogs.userName,
        action: activityLogs.action,
        summary: activityLogs.summary,
        createdAt: activityLogs.createdAt,
      })
      .from(activityLogs)
      .innerJoin(boards, eq(boards.id, activityLogs.boardId))
      .where(inArray(activityLogs.boardId, boardIds))
      .orderBy(desc(activityLogs.createdAt))
      .limit(20);

    return { activity: rows };
  });

  // -------------------------------------------------------
  // SEARCH (boards + live board objects for Ctrl+K)
  // -------------------------------------------------------
  app.get('/api/search', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;

    const query = String(((req.query ?? {}) as { q?: string }).q ?? '').trim().toLowerCase();
    const boardIds: string[] = [];

    if (principal.kind === 'board_token' && principal.scopedBoardId) {
      boardIds.push(principal.scopedBoardId);
    } else {
      const m = await db
        .select({ boardId: boardMembers.boardId })
        .from(boardMembers)
        .where(eq(boardMembers.userId, principal.userId));
      boardIds.push(...m.map((r) => r.boardId));
    }

    if (boardIds.length === 0) return { boards: [], objects: [] };

    const boardRows = await db
      .select()
      .from(boards)
      .where(and(inArray(boards.id, boardIds), eq(boards.isEval, false)));

    const matchedBoards = boardRows.filter(
      (b) => !query || b.title.toLowerCase().includes(query) || b.description.toLowerCase().includes(query)
    );

    const matchedObjects: Array<{
      boardId: string;
      boardTitle: string;
      id: string;
      type: string;
      text: string;
      color: string;
      x: number;
      y: number;
    }> = [];

    for (const b of boardRows) {
      const objs = await docManager.read(b.id, listObjects);
      for (const obj of objs) {
        const text = (obj.text || obj.label || '').toLowerCase();
        if (!query || text.includes(query) || obj.type.includes(query)) {
          if (obj.text || obj.label) {
            matchedObjects.push({
              boardId: b.id,
              boardTitle: b.title,
              id: obj.id,
              type: obj.type,
              text: obj.text || obj.label || '',
              color: obj.color,
              x: obj.x,
              y: obj.y,
            });
          }
        }
        if (matchedObjects.length >= 25) break;
      }
      if (matchedObjects.length >= 25) break;
    }

    return {
      boards: matchedBoards.slice(0, 10),
      objects: matchedObjects.slice(0, 20),
    };
  });

  // -------------------------------------------------------
  // BOARD OBJECTS API (authoritative Y.Doc, RBAC enforced)
  // -------------------------------------------------------
  app.get('/api/boards/:board_id/objects', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const objects = (await docManager.read(board_id, listObjects)).map((o) => ({
      id: o.id,
      type: o.type,
      x: o.x,
      y: o.y,
      w: o.w,
      h: o.h,
      text: o.text,
      color: o.color,
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
      createdBy: o.createdBy,
      ...(o.fromId ? { fromId: o.fromId } : {}),
      ...(o.toId ? { toId: o.toId } : {}),
      ...(o.fromX !== undefined ? { fromX: o.fromX } : {}),
      ...(o.fromY !== undefined ? { fromY: o.fromY } : {}),
      ...(o.fromOffsetX !== undefined ? { fromOffsetX: o.fromOffsetX } : {}),
      ...(o.fromOffsetY !== undefined ? { fromOffsetY: o.fromOffsetY } : {}),
      ...(o.toX !== undefined ? { toX: o.toX } : {}),
      ...(o.toY !== undefined ? { toY: o.toY } : {}),
      ...(o.toOffsetX !== undefined ? { toOffsetX: o.toOffsetX } : {}),
      ...(o.toOffsetY !== undefined ? { toOffsetY: o.toOffsetY } : {}),
      ...(o.strokeColor ? { strokeColor: o.strokeColor } : {}),
      ...(o.fontSize !== undefined ? { fontSize: o.fontSize } : {}),
      ...(o.label ? { label: o.label } : {}),
      ...(o.parentId ? { parentId: o.parentId } : {}),
      ...(o.zIndex !== undefined ? { zIndex: o.zIndex } : {}),
    }));

    return { objects };
  });

  app.post('/api/boards/:board_id/objects', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const parsed = CreateBoardObjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid board object', details: parsed.error.flatten() });
    }

    const created = await docManager.mutate(board_id, (doc) =>
      createObject(doc, parsed.data, auth.principal.userId, 'rest-api')
    );

    return reply.code(201).send({
      id: created.id,
      object: created,
    });
  });

  app.patch('/api/boards/:board_id/objects/:object_id', async (req, reply) => {
    const { board_id, object_id } = req.params as { board_id: string; object_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const parsed = UpdateBoardObjectSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid update payload', details: parsed.error.flatten() });
    }

    const updated = await docManager.mutate(board_id, (doc) => {
      if (!getObject(doc, object_id)) return null;
      return updateObject(doc, object_id, parsed.data, 'rest-api');
    });
    if (!updated) return reply.code(404).send({ error: 'Object not found' });

    return {
      id: updated!.id,
      object: updated,
    };
  });

  app.delete('/api/boards/:board_id/objects/:object_id', async (req, reply) => {
    const { board_id, object_id } = req.params as { board_id: string; object_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const ok = await docManager.mutate(board_id, (doc) =>
      deleteObject(doc, object_id, 'rest-api')
    );
    if (!ok) return reply.code(404).send({ error: 'Object not found' });

    return { deleted: true, id: object_id };
  });

  // -------------------------------------------------------
  // COMMENTS API (server-side Y.Doc write so COMMENTER works securely)
  // -------------------------------------------------------
  app.get('/api/boards/:board_id/comments', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const comments = await docManager.read(board_id, listComments);
    return { comments };
  });

  app.get('/api/notifications', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;
    if (principal.kind !== 'user') {
      return reply.code(403).send({ error: 'Notifications require an authenticated user account' });
    }

    const rows = await db
      .select({
        id: notifications.id,
        boardId: notifications.boardId,
        boardTitle: boards.title,
        commentId: notifications.commentId,
        objectId: notifications.objectId,
        actorName: notifications.actorName,
        preview: notifications.preview,
        createdAt: notifications.createdAt,
        readAt: notifications.readAt,
      })
      .from(notifications)
      .innerJoin(boards, eq(boards.id, notifications.boardId))
      .where(eq(notifications.userId, principal.userId))
      .orderBy(desc(notifications.createdAt))
      .limit(50);

    return {
      notifications: rows.map((notification) => ({
        ...notification,
        createdAt: notification.createdAt.toISOString(),
        readAt: notification.readAt?.toISOString() ?? null,
      })),
    };
  });

  app.patch('/api/notifications/:notification_id/read', async (req, reply) => {
    const principal = await requireAuth(req, reply);
    if (!principal) return;
    if (principal.kind !== 'user') {
      return reply.code(403).send({ error: 'Notifications require an authenticated user account' });
    }

    const { notification_id } = req.params as { notification_id: string };
    const updated = await db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.id, notification_id), eq(notifications.userId, principal.userId)))
      .returning({ id: notifications.id, readAt: notifications.readAt });
    if (updated.length === 0) return reply.code(404).send({ error: 'Notification not found' });
    return {
      id: updated[0].id,
      readAt: updated[0].readAt?.toISOString() ?? null,
    };
  });

  app.post('/api/boards/:board_id/comments', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canComment);
    if (!auth) return;

    const rawIdempotencyKey = req.headers['idempotency-key'];
    if (
      typeof rawIdempotencyKey !== 'string' ||
      rawIdempotencyKey.trim().length === 0 ||
      rawIdempotencyKey.length > 200
    ) {
      return reply.code(400).send({ error: 'A valid Idempotency-Key header is required' });
    }
    const idempotencyKey = rawIdempotencyKey.trim();
    const commentId = `cmt_${createHash('sha256')
      .update(board_id)
      .update('\0')
      .update(auth.principal.userId)
      .update('\0')
      .update(idempotencyKey)
      .digest('hex')}`;

    const parsed = CreateCommentSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid comment', details: parsed.error.flatten() });
    }

    const boardRows = await db
      .select({ ownerId: boards.ownerId })
      .from(boards)
      .where(eq(boards.id, board_id))
      .limit(1);
    if (boardRows.length === 0) return reply.code(404).send({ error: 'Board not found' });
    const collaborators = await listBoardCollaborators(board_id, boardRows[0].ownerId);
    const collaboratorIds = new Set(collaborators.map((collaborator) => collaborator.id));
    if (parsed.data.mentionedUserIds.some((userId) => !collaboratorIds.has(userId))) {
      return reply.code(400).send({ error: 'Mentions must reference board collaborators' });
    }
    const mentionedUsers = collaborators.filter(
      (collaborator) =>
        parsed.data.mentionedUserIds.includes(collaborator.id) &&
        collaborator.id !== auth.principal.userId
    );

    const result = await docManager.mutate(board_id, (doc) => {
      const existingComments = listComments(doc);
      const existing = existingComments.find((comment) => comment.id === commentId);
      if (existing) {
        const sameMentions =
          [...existing.mentionedUserIds].sort().join('\0') ===
          [...new Set(parsed.data.mentionedUserIds)].sort().join('\0');
        const sameObject =
          parsed.data.parentId
            ? !parsed.data.objectId || existing.objectId === parsed.data.objectId
            : existing.objectId === (parsed.data.objectId ?? null);
        const sameRequest =
          existing.authorId === auth.principal.userId &&
          existing.text === parsed.data.text &&
          existing.parentId === (parsed.data.parentId ?? null) &&
          sameObject &&
          sameMentions;
        return sameRequest
          ? ({ comment: existing, duplicate: true } as const)
          : ({ error: 'IDEMPOTENCY_KEY_REUSED' } as const);
      }

      let objectId = parsed.data.objectId ?? null;
      if (parsed.data.parentId) {
        const parent = existingComments.find((comment) => comment.id === parsed.data.parentId);
        if (!parent) return { error: 'Reply target not found' } as const;
        if (parent.parentId) return { error: 'Replies must target a thread root' } as const;
        if (objectId && objectId !== parent.objectId) {
          return { error: 'Reply object must match its thread' } as const;
        }
        objectId = parent.objectId;
      } else if (objectId && !getObject(doc, objectId)) {
        return { error: 'Comment object not found' } as const;
      }

      return {
        comment: addComment(
          doc,
          {
            id: commentId,
            objectId,
            parentId: parsed.data.parentId ?? null,
            mentionedUserIds: parsed.data.mentionedUserIds,
            authorId: auth.principal.userId,
            authorName: auth.principal.name,
            authorColor: auth.principal.color,
            text: parsed.data.text,
          },
          'rest-comment'
        ),
        duplicate: false,
      } as const;
    }, (mutationResult) => {
      if (
        !('duplicate' in mutationResult) ||
        mutationResult.duplicate ||
        !('comment' in mutationResult) ||
        !mutationResult.comment
      ) {
        return [];
      }
      return mentionedUsers.map((user) => {
        const notificationKey = `mention:${mutationResult.comment.id}:${user.id}`;
        return {
          idempotencyKey: notificationKey,
          notificationId: `ntf_${createHash('sha256').update(notificationKey).digest('hex')}`,
          userId: user.id,
          boardId: board_id,
          commentId: mutationResult.comment.id,
          objectId: mutationResult.comment.objectId,
          actorId: auth.principal.userId,
          actorName: auth.principal.name,
          preview: parsed.data.text.slice(0, 160),
        };
      });
    });
    if ('error' in result) {
      if (result.error === 'IDEMPOTENCY_KEY_REUSED') {
        return reply.code(409).send({ error: 'Idempotency key was already used for a different comment' });
      }
      return reply.code(400).send({ error: result.error });
    }
    const { comment, duplicate } = result;

    try {
      await dispatchPendingNotifications();
    } catch (err) {
      console.error(`[notifications] delivery deferred for comment ${comment.id}:`, err);
    }

    if (!duplicate) {
      await logActivity(
        board_id,
        auth.principal.userId,
        auth.principal.name,
        'comment',
        `Commented: "${parsed.data.text.slice(0, 60)}"`
      );
    }

    return reply.code(201).send({ comment });
  });

  app.patch('/api/boards/:board_id/comments/:comment_id', async (req, reply) => {
    const { board_id, comment_id } = req.params as { board_id: string; comment_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canComment);
    if (!auth) return;

    const body = (req.body ?? {}) as { resolved?: boolean };
    const ok = await docManager.mutate(board_id, (doc) =>
      resolveComment(doc, comment_id, Boolean(body.resolved), 'rest-comment')
    );
    if (!ok) return reply.code(404).send({ error: 'Comment not found' });
    return { id: comment_id, resolved: Boolean(body.resolved) };
  });

  // -------------------------------------------------------
  // VERSION HISTORY / SNAPSHOTS
  // -------------------------------------------------------
  app.get('/api/boards/:board_id/snapshots', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const snapshots = await docManager.listSnapshots(board_id);
    return { snapshots };
  });

  app.post('/api/boards/:board_id/snapshots', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const parsed = CreateSnapshotSchema.safeParse(req.body ?? {});
    const label =
      parsed.success && parsed.data.label
        ? parsed.data.label
        : `Checkpoint · ${new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}`;

    const snapshot = await docManager.createSnapshot(board_id, label, auth.principal.name);
    await logActivity(board_id, auth.principal.userId, auth.principal.name, 'snapshot', `Saved "${label}"`);
    return reply.code(201).send({ snapshot });
  });

  app.post('/api/boards/:board_id/snapshots/:snapshot_id/restore', async (req, reply) => {
    const { board_id, snapshot_id } = req.params as { board_id: string; snapshot_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canManage);
    if (!auth) return;

    try {
      const diff = await docManager.restoreSnapshot(board_id, snapshot_id, auth.principal.name);
      await logActivity(
        board_id,
        auth.principal.userId,
        auth.principal.name,
        'restore',
        `Restored version (${diff.added} added, ${diff.updated} updated, ${diff.removed} removed)`
      );
      return { restored: true, diff };
    } catch (err) {
      if ((err as Error).message === 'SNAPSHOT_NOT_FOUND') {
        return reply.code(404).send({ error: 'Snapshot not found' });
      }
      throw err;
    }
  });

  // -------------------------------------------------------
  // AI JOBS (BullMQ worker + Zod validation + authoritative apply)
  // -------------------------------------------------------
  app.post('/api/boards/:board_id/ai/cluster', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const parsed = ClusterRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Select at least 2 notes to cluster', details: parsed.error.flatten() });
    }

    const allObjs = await docManager.read(board_id, listObjects);
    const selectedNotes = allObjs
      .filter((o) => parsed.data.objectIds.includes(o.id))
      .map((o) => ({ id: o.id, text: o.text, type: o.type, color: o.color }));

    if (selectedNotes.length < 2) {
      return reply.code(400).send({ error: 'At least 2 existing objects must be selected' });
    }

    const jobId = generateId('aij');
    await db.insert(aiJobs).values({
      id: jobId,
      boardId: board_id,
      userId: auth.principal.userId,
      kind: 'cluster',
      status: 'queued',
      input: { notes: selectedNotes },
    });

    const enqueued = await enqueueAiJob({
      jobId,
      boardId: board_id,
      kind: 'cluster',
      input: { notes: selectedNotes },
    });

    if (!enqueued) {
      await db
        .update(aiJobs)
        .set({ status: 'failed', error: 'AI background queue (Redis) is unreachable', updatedAt: new Date() })
        .where(eq(aiJobs.id, jobId));
      return reply.code(503).send({ error: 'AI queue unavailable (Redis not reachable)' });
    }

    return reply.code(202).send({ jobId, status: 'queued' });
  });

  app.post('/api/boards/:board_id/ai/diagram', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const parsed = DiagramRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Enter a diagram description (3+ characters)' });
    }

    const jobId = generateId('aij');
    await db.insert(aiJobs).values({
      id: jobId,
      boardId: board_id,
      userId: auth.principal.userId,
      kind: 'diagram',
      status: 'queued',
      input: { prompt: parsed.data.prompt },
    });

    const enqueued = await enqueueAiJob({
      jobId,
      boardId: board_id,
      kind: 'diagram',
      input: { prompt: parsed.data.prompt },
    });

    if (!enqueued) {
      await db
        .update(aiJobs)
        .set({ status: 'failed', error: 'AI background queue (Redis) is unreachable', updatedAt: new Date() })
        .where(eq(aiJobs.id, jobId));
      return reply.code(503).send({ error: 'AI queue unavailable (Redis not reachable)' });
    }

    return reply.code(202).send({ jobId, status: 'queued' });
  });

  app.post('/api/boards/:board_id/ai/summary', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const { objs, comments } = await docManager.read(board_id, (doc) => ({
      objs: listObjects(doc).map((o) => ({
        id: o.id,
        type: o.type,
        text: o.text || o.label || '',
      })),
      comments: listComments(doc).map((c) => ({ text: c.text, author: c.authorName })),
    }));

    const jobId = generateId('aij');
    await db.insert(aiJobs).values({
      id: jobId,
      boardId: board_id,
      userId: auth.principal.userId,
      kind: 'summary',
      status: 'queued',
      input: { objects: objs, comments },
    });

    const enqueued = await enqueueAiJob({
      jobId,
      boardId: board_id,
      kind: 'summary',
      input: { objects: objs, comments },
    });

    if (!enqueued) {
      await db
        .update(aiJobs)
        .set({ status: 'failed', error: 'AI background queue (Redis) is unreachable', updatedAt: new Date() })
        .where(eq(aiJobs.id, jobId));
      return reply.code(503).send({ error: 'AI queue unavailable (Redis not reachable)' });
    }

    return reply.code(202).send({ jobId, status: 'queued' });
  });

  app.get('/api/boards/:board_id/ai/jobs', async (req, reply) => {
    const { board_id } = req.params as { board_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const jobs = await db
      .select()
      .from(aiJobs)
      .where(eq(aiJobs.boardId, board_id))
      .orderBy(desc(aiJobs.createdAt))
      .limit(20);

    return { jobs };
  });

  app.get('/api/boards/:board_id/ai/jobs/:job_id', async (req, reply) => {
    const { board_id, job_id } = req.params as { board_id: string; job_id: string };
    const auth = await requireBoardAccess(req, reply, board_id);
    if (!auth) return;

    const rows = await db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.id, job_id), eq(aiJobs.boardId, board_id)))
      .limit(1);

    if (rows.length === 0) return reply.code(404).send({ error: 'AI job not found' });
    return { job: rows[0] };
  });

  app.post('/api/boards/:board_id/ai/jobs/:job_id/apply', async (req, reply) => {
    const { board_id, job_id } = req.params as { board_id: string; job_id: string };
    const auth = await requireBoardAccess(req, reply, board_id, canEdit);
    if (!auth) return;

    const rows = await db
      .select()
      .from(aiJobs)
      .where(and(eq(aiJobs.id, job_id), eq(aiJobs.boardId, board_id)))
      .limit(1);

    if (rows.length === 0) return reply.code(404).send({ error: 'AI job not found' });
    const job = rows[0];
    if (job.status !== 'completed' || !job.result) {
      return reply.code(400).send({ error: 'AI job is not ready to apply' });
    }

    if (job.kind === 'cluster') {
      if (job.applied) {
        return reply.code(409).send({ error: 'This clustering job has already been applied' });
      }
      const validated = ClusterResultSchema.safeParse(job.result);
      if (!validated.success) {
        return reply.code(422).send({ error: 'AI cluster output failed schema validation' });
      }
      const claimed = await db
        .update(aiJobs)
        .set({ applied: true, updatedAt: new Date() })
        .where(and(eq(aiJobs.id, job_id), eq(aiJobs.boardId, board_id), eq(aiJobs.applied, false)))
        .returning({ id: aiJobs.id });
      if (claimed.length === 0) {
        return reply.code(409).send({ error: 'This clustering job has already been applied' });
      }

      await docManager.createSnapshot(board_id, `Before AI ${job.kind}`, auth.principal.name);
      const outcome = await docManager.mutate(board_id, (doc) => {
        const before = listObjects(doc).filter((object) =>
          validated.data.clusters.some((cluster) => cluster.objectIds.includes(object.id))
        );
        const result = applyClustersToDoc(doc, validated.data, auth.principal.userId, 'ai-cluster');
        const changedIds = new Set([...result.frameIds, ...result.movedIds]);
        const after = listObjects(doc).filter((object) => changedIds.has(object.id));
        return { ...result, undo: { before, after } };
      });
      await logActivity(board_id, auth.principal.userId, auth.principal.name, 'ai', 'Applied AI sticky note clusters');
      return { applied: true, kind: 'cluster', ...outcome };
    }

    if (job.kind === 'diagram') {
      const validated = DiagramResultSchema.safeParse(job.result);
      if (!validated.success) {
        return reply.code(422).send({ error: 'AI diagram output failed schema validation' });
      }
      const claimed = await db
        .update(aiJobs)
        .set({ applied: true, updatedAt: new Date() })
        .where(and(eq(aiJobs.id, job_id), eq(aiJobs.boardId, board_id), eq(aiJobs.applied, false)))
        .returning({ id: aiJobs.id });
      if (claimed.length === 0) {
        return reply.code(409).send({ error: 'This diagram job has already been applied' });
      }

      await docManager.createSnapshot(board_id, `Before AI ${job.kind}`, auth.principal.name);
      const body = (req.body ?? {}) as { originX?: number; originY?: number };
      const created = await docManager.mutate(board_id, (doc) => {
        const existing = listObjects(doc);
        const defaultX =
          existing.length > 0 ? Math.max(...existing.map((o) => o.x + o.w)) + 120 : -320;
        const originPoint = {
          x: typeof body.originX === 'number' ? body.originX : defaultX,
          y: typeof body.originY === 'number' ? body.originY : -180,
        };
        return applyDiagramToDoc(
          doc,
          validated.data,
          originPoint,
          auth.principal.userId,
          'ai-diagram'
        );
      });
      await logActivity(board_id, auth.principal.userId, auth.principal.name, 'ai', `Generated diagram "${validated.data.title}"`);
      return {
        applied: true,
        kind: 'diagram',
        createdIds: created.map((c) => c.id),
        undo: { before: [], after: created },
      };
    }

    await docManager.createSnapshot(board_id, `Before AI ${job.kind}`, auth.principal.name);
    return reply.code(400).send({ error: 'Summary jobs do not mutate canvas objects' });
  });

  // Internal endpoint used exclusively by @mirro/worker to report validated job status/results
  app.patch('/api/internal/ai/jobs/:job_id', async (req, reply) => {
    const token = extractBearerToken(req.headers.authorization);
    if (!token || !safeEqual(token, config.internalServiceToken)) {
      return reply.code(401).send({ error: 'Invalid internal service token' });
    }
    const { job_id } = req.params as { job_id: string };
    const body = (req.body ?? {}) as {
      status: 'processing' | 'completed' | 'failed';
      kind?: string;
      result?: unknown;
      error?: string;
    };

    if (body.status === 'completed' && body.kind && body.result) {
      if (body.kind === 'cluster') {
        const check = ClusterResultSchema.safeParse(body.result);
        if (!check.success) {
          await db
            .update(aiJobs)
            .set({ status: 'failed', error: 'Validation failed for cluster output', updatedAt: new Date() })
            .where(eq(aiJobs.id, job_id));
          return reply.code(422).send({ error: 'Invalid cluster result schema' });
        }
      } else if (body.kind === 'diagram') {
        const check = DiagramResultSchema.safeParse(body.result);
        if (!check.success) {
          await db
            .update(aiJobs)
            .set({ status: 'failed', error: 'Validation failed for diagram output', updatedAt: new Date() })
            .where(eq(aiJobs.id, job_id));
          return reply.code(422).send({ error: 'Invalid diagram result schema' });
        }
      } else if (body.kind === 'summary') {
        const check = SummaryResultSchema.safeParse(body.result);
        if (!check.success) {
          await db
            .update(aiJobs)
            .set({ status: 'failed', error: 'Validation failed for summary output', updatedAt: new Date() })
            .where(eq(aiJobs.id, job_id));
          return reply.code(422).send({ error: 'Invalid summary result schema' });
        }
      }
    }

    await db
      .update(aiJobs)
      .set({
        status: body.status,
        ...(body.result !== undefined ? { result: body.result } : {}),
        ...(body.error !== undefined ? { error: body.error } : {}),
        updatedAt: new Date(),
      })
      .where(eq(aiJobs.id, job_id));

    return { ok: true };
  });

  return app;
}

async function main() {
  const serviceRole = process.env.MIRRO_SERVICE_ROLE;
  if (serviceRole && serviceRole !== 'api' && serviceRole !== 'sync') {
    throw new Error(`Invalid MIRRO_SERVICE_ROLE: ${serviceRole}`);
  }

  const runApi = serviceRole !== 'sync';
  const runSync = serviceRole !== 'api';

  await ensureDatabaseSchema();
  const app = runApi ? await buildApp() : undefined;
  const hocuspocus = runSync ? createCollaborationServer() : undefined;
  const stopBoardUpdatePublisher = app || hocuspocus ? startBoardUpdatePublisher() : undefined;
  const stopBoardUpdateSubscriber =
    app || hocuspocus
      ? startBoardUpdateSubscriber(docManager, () => [
          ...docManager.activeBoardIds(),
          ...(hocuspocus?.documents.keys() ?? []),
        ])
      : undefined;

  if (hocuspocus) await hocuspocus.listen();
  if (app) await app.listen({ port: config.apiPort, host: '0.0.0.0' });
  const stopNotificationOutboxWorker = app ? startNotificationOutboxWorker() : undefined;
  const aiWorker =
    app && serviceRole === 'api'
      ? spawn(
          process.execPath,
          [fileURLToPath(new URL('../../worker/dist/index.js', import.meta.url))],
          {
            env: {
              ...process.env,
              API_URL: process.env.API_URL ?? `http://127.0.0.1:${config.apiPort}`,
            },
            stdio: 'inherit',
          }
        )
      : undefined;

  if (app) {
    console.log(`MIRRO API listening on http://localhost:${config.apiPort}`);
    console.log(`Eval API: ${config.enableEvalApi ? 'ENABLED' : 'DISABLED'} | AI Provider: ${config.aiProvider}`);
  }
  if (hocuspocus) {
    console.log(`MIRRO Hocuspocus WS listening on ws://localhost:${config.hocuspocusPort}`);
  }

  let shutdownPromise: Promise<void> | undefined;
  const shutdown = () => {
    shutdownPromise ??= (async () => {
      const workerShutdown = aiWorker
        ? new Promise<void>((resolve) => {
            if (!aiWorker.pid || aiWorker.exitCode !== null || aiWorker.signalCode !== null) {
              resolve();
              return;
            }
            aiWorker.once('exit', () => resolve());
            if (!aiWorker.kill('SIGTERM')) resolve();
          })
        : Promise.resolve();
      await Promise.allSettled([workerShutdown]);

      const serviceShutdowns = await Promise.allSettled([
        ...(stopNotificationOutboxWorker ? [stopNotificationOutboxWorker()] : []),
        ...(stopBoardUpdatePublisher ? [stopBoardUpdatePublisher()] : []),
        ...(stopBoardUpdateSubscriber ? [stopBoardUpdateSubscriber()] : []),
        ...(hocuspocus ? [hocuspocus.destroy()] : []),
        ...(app ? [app.close()] : []),
      ]);
      const databaseShutdown = await Promise.allSettled([pool.end()]);
      const failures = [...serviceShutdowns, ...databaseShutdown].filter(
        (result) => result.status === 'rejected'
      );
      if (failures.length > 0) {
        console.error('Errors occurred during graceful shutdown:', failures);
        process.exitCode = 1;
      }
    })();
    return shutdownPromise;
  };
  aiWorker?.on('error', (error) => {
    if (shutdownPromise) return;
    console.error('[ai-worker] Process error:', error);
    process.exitCode = 1;
    void shutdown();
  });
  aiWorker?.on('exit', (code, signal) => {
    if (shutdownPromise) return;
    console.error(`[ai-worker] Exited unexpectedly (code=${code}, signal=${signal})`);
    process.exitCode = 1;
    void shutdown();
  });
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const isMainModule = process.argv[1] && process.argv[1].endsWith('server.js') || process.argv[1]?.endsWith('server.ts');
if (isMainModule && !process.env.VITEST) {
  main().catch((err) => {
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });
}
