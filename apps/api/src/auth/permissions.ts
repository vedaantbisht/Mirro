import { and, eq } from 'drizzle-orm';
import type { BoardRole } from '@mirro/shared';
import { db } from '../database/client.js';
import { boardAccessTokens, boardMembers, boards, users } from '../database/schema.js';
import { hashToken, verifyJwt, type AuthPrincipal } from './security.js';

export async function resolvePrincipal(token: string | null): Promise<AuthPrincipal | null> {
  if (!token) return null;

  // 1. Check JWT user token
  const jwtPayload = verifyJwt(token);
  if (jwtPayload) {
    return {
      kind: 'user',
      userId: jwtPayload.sub,
      name: jwtPayload.name,
      email: jwtPayload.email,
      color: jwtPayload.color,
    };
  }

  // 2. Check opaque board access token (eval tokens, share tokens)
  const tokenHash = hashToken(token);
  const rows = await db
    .select()
    .from(boardAccessTokens)
    .where(eq(boardAccessTokens.tokenHash, tokenHash))
    .limit(1);

  if (rows.length === 0) return null;
  const row = rows[0];
  const role = row.role as BoardRole;
  let userName = `${role.charAt(0)}${role.slice(1).toLowerCase()} Guest`;
  let color = '#2557FF';
  if (role === 'OWNER') color = '#171614';
  else if (role === 'EDITOR') color = '#0FA974';
  else if (role === 'COMMENTER') color = '#FF8A2B';
  else if (role === 'VIEWER') color = '#6B665D';

  if (row.userId) {
    const userRows = await db.select().from(users).where(eq(users.id, row.userId)).limit(1);
    if (userRows.length > 0) {
      userName = userRows[0].name;
      color = userRows[0].avatarColor;
    }
  }

  return {
    kind: 'board_token',
    userId: row.userId ?? `token_${row.id}`,
    name: userName,
    color,
    scopedBoardId: row.boardId,
    scopedRole: role,
  };
}

export async function getBoardRole(
  principal: AuthPrincipal,
  boardId: string
): Promise<BoardRole | null> {
  if (principal.kind === 'board_token') {
    if (principal.scopedBoardId !== boardId) return null;
    return principal.scopedRole ?? null;
  }

  const boardRows = await db.select({ ownerId: boards.ownerId }).from(boards).where(eq(boards.id, boardId)).limit(1);
  if (boardRows.length === 0) return null;
  if (boardRows[0].ownerId === principal.userId) return 'OWNER';

  const memberRows = await db
    .select({ role: boardMembers.role })
    .from(boardMembers)
    .where(and(eq(boardMembers.boardId, boardId), eq(boardMembers.userId, principal.userId)))
    .limit(1);

  if (memberRows.length === 0) return null;
  return memberRows[0].role as BoardRole;
}
