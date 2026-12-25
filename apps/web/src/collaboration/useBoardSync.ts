import { useEffect, useRef, useState, useCallback } from 'react';
import * as Y from 'yjs';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { IndexeddbPersistence } from 'y-indexeddb';
import type { BoardComment, BoardObject, BoardRole, CollaboratorPresence } from '@mirro/shared';
import {
  createBoardDoc,
  createObject,
  deleteObjects,
  getObjectsMap,
  listComments,
  listObjects,
  moveObjects,
  resizeConnectorEndpoint as resizeModelConnectorEndpoint,
  updateObject,
} from '@mirro/board-model';
import { WS_BASE } from '../lib/api';
import { attachAiUndo, type AiUndoCommand } from './aiUndo';

export type SyncStatus = 'connecting' | 'synced' | 'offline' | 'error';

interface UseBoardSyncArgs {
  boardId: string;
  token: string | null;
  user: { id: string; name: string; color: string };
  role: BoardRole;
}

export function useBoardSync({ boardId, token, user, role }: UseBoardSyncArgs) {
  const docRef = useRef<Y.Doc | null>(null);
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const undoManagerRef = useRef<Y.UndoManager | null>(null);
  const aiUndoRef = useRef<ReturnType<typeof attachAiUndo> | null>(null);

  const [objects, setObjects] = useState<BoardObject[]>([]);
  const [comments, setComments] = useState<BoardComment[]>([]);
  const [status, setStatus] = useState<SyncStatus>('connecting');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [collaborators, setCollaborators] = useState<CollaboratorPresence[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const refreshFromDoc = useCallback((doc: Y.Doc) => {
    setObjects(listObjects(doc));
    setComments(listComments(doc));
  }, []);

  useEffect(() => {
    if (!boardId || !token) return;

    const doc = createBoardDoc();
    docRef.current = doc;

    // 1. Local offline persistence via IndexedDB
    const idb = new IndexeddbPersistence(`mirro-board-${boardId}`, doc);
    idb.on('synced', () => {
      refreshFromDoc(doc);
    });

    // 2. UndoManager scoped to local edits and AI undo markers
    const objectsMap = getObjectsMap(doc);
    const aiUndoMarkers = doc.getMap<boolean>('aiUndoMarkers');
    const trackedOrigins = new Set<unknown>(['local-ui']);
    const undoManager = new Y.UndoManager([objectsMap], {
      trackedOrigins,
      captureTimeout: 400,
    });
    const aiUndo = attachAiUndo(doc, undoManager, trackedOrigins);
    undoManager.addToScope(aiUndoMarkers);
    undoManagerRef.current = undoManager;
    aiUndoRef.current = aiUndo;

    const updateUndoState = () => {
      setCanUndo(undoManager.undoStack.length > 0);
      setCanRedo(undoManager.redoStack.length > 0);
    };
    undoManager.on('stack-item-added', updateUndoState);
    undoManager.on('stack-item-popped', updateUndoState);
    undoManager.on('stack-cleared', updateUndoState);

    // 3. Observe Y.Doc changes -> update React state smoothly
    const onDocChange = () => {
      refreshFromDoc(doc);
    };
    doc.on('update', onDocChange);

    // 4. Hocuspocus real-time WebSocket provider
    setStatus('connecting');
    setErrorMessage(null);
    const provider = new HocuspocusProvider({
      url: WS_BASE,
      name: boardId,
      document: doc,
      token,
      onConnect: () => {
        setStatus('synced');
        setErrorMessage(null);
      },
      onSynced: () => {
        setStatus('synced');
        refreshFromDoc(doc);
      },
      onDisconnect: () => {
        setStatus('offline');
      },
      onAuthenticationFailed: ({ reason }) => {
        setStatus('error');
        setErrorMessage(reason || 'Authentication failed');
      },
      onAwarenessUpdate: ({ states }) => {
        const list: CollaboratorPresence[] = [];
        for (const s of states) {
          const client = s.user as
            | { id?: string; name?: string; color?: string; role?: BoardRole }
            | undefined;
          if (!client || !client.name) continue;
          if (s.clientId === doc.clientID) continue;
          list.push({
            clientId: Number(s.clientId),
            userId: client.id ?? 'anon',
            name: client.name,
            color: client.color ?? '#2557FF',
            role: client.role ?? 'VIEWER',
            cursor: (s.cursor as { x: number; y: number } | null | undefined) ?? null,
            selectedIds: Array.isArray(s.selectedIds) ? (s.selectedIds as string[]) : [],
          });
        }
        setCollaborators(list);
      },
    });
    providerRef.current = provider;

    // Broadcast own presence info
    provider.setAwarenessField('user', {
      id: user.id,
      name: user.name,
      color: user.color,
      role,
    });

    const handleOnline = () => setStatus('connecting');
    const handleOffline = () => setStatus('offline');
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      doc.off('update', onDocChange);
      aiUndo.destroy();
      undoManager.destroy();
      provider.destroy();
      idb.destroy();
      doc.destroy();
      docRef.current = null;
      providerRef.current = null;
      undoManagerRef.current = null;
      aiUndoRef.current = null;
    };
  }, [boardId, token, user.id, user.name, user.color, role, refreshFromDoc]);

  const updateCursor = useCallback((x: number, y: number) => {
    providerRef.current?.setAwarenessField('cursor', { x, y });
  }, []);

  const clearCursor = useCallback(() => {
    providerRef.current?.setAwarenessField('cursor', null);
  }, []);

  const updateSelectionAwareness = useCallback((selectedIds: string[]) => {
    providerRef.current?.setAwarenessField('selectedIds', selectedIds);
  }, []);

  const addObject = useCallback(
    (input: Parameters<typeof createObject>[1]) => {
      const doc = docRef.current;
      if (!doc) return null;
      return createObject(doc, input, user.id, 'local-ui');
    },
    [user.id]
  );

  const patchObject = useCallback(
    (id: string, patch: Parameters<typeof updateObject>[2]) => {
      const doc = docRef.current;
      if (!doc) return null;
      return updateObject(doc, id, patch, 'local-ui');
    },
    []
  );

  const batchMoveObjects = useCallback(
    (moves: Array<{ id: string; x: number; y: number }>) => {
      const doc = docRef.current;
      if (!doc || moves.length === 0) return;
      moveObjects(doc, moves, 'local-ui');
    },
    []
  );

  const resizeConnectorEndpoint = useCallback(
    (id: string, endpoint: 'from' | 'to', x: number, y: number) => {
      const doc = docRef.current;
      if (!doc) return null;
      return resizeModelConnectorEndpoint(doc, id, endpoint, x, y, 'local-ui');
    },
    []
  );

  const removeObjects = useCallback((ids: string[]) => {
    const doc = docRef.current;
    if (!doc || ids.length === 0) return 0;
    return deleteObjects(doc, ids, 'local-ui');
  }, []);

  const undo = useCallback(() => {
    undoManagerRef.current?.undo();
  }, []);

  const redo = useCallback(() => {
    undoManagerRef.current?.redo();
  }, []);

  const registerAiUndo = useCallback((command: AiUndoCommand) => {
    const doc = docRef.current;
    const aiUndo = aiUndoRef.current;
    if (!doc || !aiUndo) return Promise.resolve(false);

    const expectedIds = new Set(command.after.map((object) => object.id));
    const tryRegister = () => {
      const currentIds = new Set(listObjects(doc).map((object) => object.id));
      if (![...expectedIds].every((id) => currentIds.has(id))) return false;
      aiUndo.register(command);
      return true;
    };
    if (tryRegister()) return Promise.resolve(true);

    return new Promise<boolean>((resolve) => {
      const finish = (registered: boolean) => {
        doc.off('update', onUpdate);
        clearTimeout(timeout);
        resolve(registered);
      };
      const onUpdate = () => {
        if (tryRegister()) finish(true);
      };
      const timeout = setTimeout(() => finish(false), 5000);
      doc.on('update', onUpdate);
      if (tryRegister()) finish(true);
    });
  }, []);

  return {
    docRef,
    objects,
    comments,
    status,
    errorMessage,
    collaborators,
    canUndo,
    canRedo,
    updateCursor,
    clearCursor,
    updateSelectionAwareness,
    addObject,
    patchObject,
    batchMoveObjects,
    resizeConnectorEndpoint,
    removeObjects,
    undo,
    redo,
    registerAiUndo,
  };
}
