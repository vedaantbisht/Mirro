import { Server } from '@hocuspocus/server';
import * as Y from 'yjs';
import { canEdit } from '@mirro/shared';
import { config } from '../config.js';
import { getBoardRole, resolvePrincipal } from '../auth/permissions.js';
import { BoardDocManager, docManager } from '../services/docManager.js';

const ORIGIN_API_SYNC = 'mirro-api-sync';

function readVarUint(bytes: Uint8Array, start: number): { value: number; next: number } {
  let value = 0;
  let multiplier = 1;
  let offset = start;
  while (offset < bytes.length && multiplier <= Number.MAX_SAFE_INTEGER) {
    const byte = bytes[offset++];
    value += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) return { value, next: offset };
    multiplier *= 128;
  }
  throw new Error('Malformed Hocuspocus message');
}

export function extractYjsUpdate(message: Uint8Array): Uint8Array | null {
  const documentName = readVarUint(message, 0);
  let offset = documentName.next + documentName.value;
  if (offset > message.length) throw new Error('Malformed Hocuspocus document name');

  const outerType = readVarUint(message, offset);
  offset = outerType.next;
  if (outerType.value !== 0 && outerType.value !== 4) return null;

  const syncType = readVarUint(message, offset);
  offset = syncType.next;
  if (syncType.value !== 1 && syncType.value !== 2) return null;

  const updateLength = readVarUint(message, offset);
  offset = updateLength.next;
  if (offset + updateLength.value > message.length) {
    throw new Error('Malformed Hocuspocus Yjs update');
  }
  return message.slice(offset, offset + updateLength.value);
}

export interface PersistenceGatePayload {
  connection: { context: { user?: { role?: string } }; readOnly: boolean | Boolean };
  documentName: string;
  update: Uint8Array;
}

export async function gateIncomingMessage(
  manager: BoardDocManager,
  payload: PersistenceGatePayload
): Promise<void> {
  const role = payload.connection.context?.user?.role;
  const editable = role === 'OWNER' || role === 'EDITOR';
  if (!editable) {
    payload.connection.readOnly = true;
    return;
  }

  try {
    await manager.ensureWritable(payload.documentName);
    const update = extractYjsUpdate(payload.update);
    if (update) {
      await manager.acceptIncomingUpdate(payload.documentName, update);
    }
    payload.connection.readOnly = false;
  } catch (err) {
    payload.connection.readOnly = true;
    console.error(`[hocuspocus] Rejected board update for ${payload.documentName}:`, err);
  }
}

export function createCollaborationServer(manager: BoardDocManager = docManager) {
  const server = Server.configure({
    port: config.hocuspocusPort,
    name: 'mirro-hocuspocus',
    quiet: true,
    timeout: 30000,
    debounce: 250,
    maxDebounce: 1500,

    async onAuthenticate(data) {
      const token = data.token?.trim() || null;
      const principal = await resolvePrincipal(token);
      if (!principal) {
        throw new Error('Unauthorized: invalid or missing token');
      }

      const boardId = data.documentName;
      const role = await getBoardRole(principal, boardId);
      if (!role) {
        throw new Error('Forbidden: insufficient board access');
      }

      // Server-side enforcement: VIEWER & COMMENTER cannot mutate the Y.Doc over WebSocket
      const editable = canEdit(role);
      if (data.connection) {
        data.connection.readOnly = !editable;
      }

      return {
        user: {
          id: principal.userId,
          name: principal.name,
          color: principal.color,
          role,
          readOnly: !editable,
        },
      };
    },

    async onLoadDocument(data) {
      const boardId = data.documentName;
      await manager.reconcileFromDatabase(boardId);
      const state = await manager.encodeState(boardId);
      if (state.byteLength > 0) {
        Y.applyUpdate(data.document, state, ORIGIN_API_SYNC);
      }
      return data.document;
    },

    async beforeHandleMessage(data) {
      await gateIncomingMessage(manager, data);
    },

    async onChange(data) {
      // Only propagate updates originated by WebSocket clients (avoid echo loop from REST API sync)
      if (data.transactionOrigin === ORIGIN_API_SYNC) return;
      if (!data.update || data.update.byteLength === 0) return;

      const boardId = data.documentName;
      await manager.applyRemoteUpdate(boardId, data.update);
    },

    async onStoreDocument(data) {
      const boardId = data.documentName;
      await manager.flush(boardId);
    },
  });

  // Wire REST/AI/restore mutations -> live Hocuspocus connected clients
  manager.setBroadcaster((boardId, update) => {
    const liveDoc = server.documents.get(boardId);
    if (!liveDoc) return false;
    Y.applyUpdate(liveDoc, update, ORIGIN_API_SYNC);
    return true;
  });

  return server;
}
