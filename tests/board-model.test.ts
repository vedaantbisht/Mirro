import { describe, it, expect } from 'vitest';
import * as Y from 'yjs';
import {
  addComment,
  applyClustersToDoc,
  applyDiagramToDoc,
  createBoardDoc,
  createObject,
  deleteObject,
  getConnectorEndpoints,
  getObjectsMap,
  getObject,
  listComments,
  listObjects,
  moveObjects,
  resizeConnectorEndpoint,
  resolveComment,
  restoreSnapshotState,
  updateObject,
} from '@mirro/board-model';

describe('board-model (authoritative Y.Doc)', () => {
  it('creates, updates, reads, and deletes all 6 object types', () => {
    const doc = createBoardDoc();
    const types = ['sticky', 'rect', 'ellipse', 'text', 'connector', 'frame'] as const;

    const ids: string[] = [];
    for (const [i, type] of types.entries()) {
      const obj = createObject(doc, {
        type,
        x: i * 100,
        y: i * 50,
        w: 200,
        h: 140,
        text: `Object ${type}`,
      }, 'tester');
      ids.push(obj.id);
      expect(obj.x).toBe(i * 100);
      expect(obj.y).toBe(i * 50);
      expect(obj.w).toBe(200);
      expect(obj.h).toBe(140);
      expect(obj.text).toBe(`Object ${type}`);
    }

    expect(listObjects(doc)).toHaveLength(6);
    for (const [i, id] of ids.entries()) {
      const moved = updateObject(doc, id, {
        x: i * 100 + 10,
        y: i * 50 + 20,
        w: 220,
        h: 150,
      });
      expect(moved).toMatchObject({
        x: i * 100 + 10,
        y: i * 50 + 20,
        w: 220,
        h: 150,
      });
    }

    const updated = updateObject(doc, ids[0], { x: 999, text: 'Updated sticky' });
    expect(updated?.x).toBe(999);
    expect(updated?.text).toBe('Updated sticky');
    expect(getObject(doc, ids[0])?.text).toBe('Updated sticky');

    expect(deleteObject(doc, ids[1])).toBe(true);
    expect(listObjects(doc)).toHaveLength(5);
  });

  it('moves and resizes connected connectors without detaching their endpoints', () => {
    const doc = createBoardDoc();
    const from = createObject(doc, { type: 'rect', x: 0, y: 0, w: 100, h: 100, text: '' });
    const to = createObject(doc, { type: 'ellipse', x: 300, y: 0, w: 100, h: 100, text: '' });
    const connector = createObject(doc, {
      type: 'connector',
      x: 100,
      y: 50,
      w: 200,
      h: 1,
      text: '',
      fromId: from.id,
      toId: to.id,
      fromX: 100,
      fromY: 50,
      toX: 300,
      toY: 50,
    });
    moveObjects(doc, [{ id: connector.id, x: 120, y: 80 }], 'local-ui');
    let updated = getObject(doc, connector.id)!;
    expect(updated).toMatchObject({ fromId: from.id, toId: to.id });
    expect(getConnectorEndpoints(updated, new Map(listObjects(doc).map((object) => [object.id, object]))))
      .toEqual({ x1: 120, y1: 80, x2: 320, y2: 80 });

    resizeConnectorEndpoint(doc, connector.id, 'from', 150, 110, 'local-ui');
    updated = getObject(doc, connector.id)!;
    const resized = getConnectorEndpoints(updated, new Map(listObjects(doc).map((object) => [object.id, object])));
    expect(resized).toEqual({ x1: 150, y1: 110, x2: 320, y2: 80 });
    expect(updated.fromId).toBe(from.id);
    expect(updated.toId).toBe(to.id);

    moveObjects(doc, [{ id: from.id, x: 10, y: 0 }], 'local-ui');
    const afterNodeMove = getConnectorEndpoints(
      getObject(doc, connector.id)!,
      new Map(listObjects(doc).map((object) => [object.id, object]))
    );
    expect(afterNodeMove).toEqual({ x1: 160, y1: 110, x2: 320, y2: 80 });
  });

  it('limits undo and redo to local-origin edits', () => {
    const doc = createBoardDoc();
    const undoManager = new Y.UndoManager([getObjectsMap(doc)], {
      trackedOrigins: new Set(['local-ui']),
      captureTimeout: 0,
    });
    const localObject = createObject(
      doc,
      { type: 'sticky', x: 0, y: 0, w: 100, h: 100, text: 'Local' },
      'local-user',
      'local-ui'
    );
    const remoteObject = createObject(
      doc,
      { type: 'rect', x: 200, y: 0, w: 100, h: 100, text: 'Remote' },
      'other-user',
      'remote-update'
    );

    undoManager.undo();
    expect(getObject(doc, localObject.id)).toBeNull();
    expect(getObject(doc, remoteObject.id)).not.toBeNull();
    undoManager.redo();
    expect(getObject(doc, localObject.id)).not.toBeNull();
    expect(getObject(doc, remoteObject.id)).not.toBeNull();
    undoManager.destroy();
  });

  it('uses forward compensating transaction for snapshot restore without replacing Y.Doc', () => {
    const doc = createBoardDoc();
    const a = createObject(doc, { type: 'sticky', x: 10, y: 20, w: 200, h: 150, text: 'Original A' }, 'u1');
    const snapshotV1 = Y.encodeStateAsUpdate(doc);

    // Mutate after snapshot
    updateObject(doc, a.id, { x: 500, text: 'Changed A' });
    const b = createObject(doc, { type: 'rect', x: 300, y: 400, w: 180, h: 100, text: 'Added B' }, 'u1');
    expect(listObjects(doc)).toHaveLength(2);

    const docIdentity = doc;
    const diff = restoreSnapshotState(doc, snapshotV1);
    expect(doc).toBe(docIdentity);
    expect(diff.removed).toBe(1);
    expect(getObject(doc, b.id)).toBeNull();
    expect(getObject(doc, a.id)?.x).toBe(10);
    expect(getObject(doc, a.id)?.text).toBe('Original A');
  });

  it('preserves edits received during a snapshot restore', () => {
    const doc = createBoardDoc();
    const object = createObject(
      doc,
      { type: 'sticky', x: 10, y: 20, w: 200, h: 150, text: 'Original' },
      'u1'
    );
    const concurrentDelete = createObject(
      doc,
      { type: 'rect', x: 300, y: 20, w: 180, h: 100, text: 'Delete concurrently' },
      'u1'
    );
    const thread = addComment(doc, {
      objectId: object.id,
      parentId: null,
      mentionedUserIds: ['u2'],
      authorId: 'u1',
      authorName: 'Alice',
      authorColor: '#2557FF',
      text: 'Original comment',
    });
    const targetSnapshot = Y.encodeStateAsUpdate(doc);

    updateObject(doc, object.id, { x: 300, text: 'Edited before restore', color: '#FF5D47' });
    const removedByRestore = createObject(
      doc,
      { type: 'ellipse', x: 500, y: 20, w: 150, h: 120, text: 'Remove on restore' },
      'u1'
    );
    const restoreStartedState = Y.encodeStateAsUpdate(doc);

    updateObject(doc, object.id, { x: 900, text: 'Concurrent edit' });
    const concurrentAdd = createObject(
      doc,
      { type: 'text', x: 700, y: 20, w: 200, h: 50, text: 'Concurrent addition' },
      'u2'
    );
    deleteObject(doc, concurrentDelete.id);
    resolveComment(doc, thread.id, true);
    const concurrentComment = addComment(doc, {
      objectId: object.id,
      parentId: thread.id,
      authorId: 'u2',
      authorName: 'Bob',
      authorColor: '#FF5D47',
      text: 'Concurrent reply',
    });

    restoreSnapshotState(doc, targetSnapshot, 'snapshot-restore', restoreStartedState);

    expect(getObject(doc, object.id)).toMatchObject({
      x: 900,
      text: 'Concurrent edit',
      color: '#FFE66D',
    });
    expect(getObject(doc, concurrentDelete.id)).toBeNull();
    expect(getObject(doc, removedByRestore.id)).toBeNull();
    expect(getObject(doc, concurrentAdd.id)?.text).toBe('Concurrent addition');
    expect(listComments(doc).find((comment) => comment.id === thread.id)).toMatchObject({
      resolved: true,
      mentionedUserIds: ['u2'],
    });
    expect(listComments(doc).some((comment) => comment.id === concurrentComment.id)).toBe(true);
  });

  it('clusters notes while keeping every original note intact', () => {
    const doc = createBoardDoc();
    const n1 = createObject(doc, { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'AI clustering idea' }, 'u1');
    const n2 = createObject(doc, { type: 'sticky', x: 200, y: 0, w: 200, h: 150, text: 'Live cursor sync' }, 'u1');
    const n3 = createObject(doc, { type: 'sticky', x: 400, y: 0, w: 200, h: 150, text: 'Offline sync support' }, 'u1');

    const { frameIds, movedIds } = applyClustersToDoc(
      doc,
      {
        clusters: [
          { label: 'AI', color: '#E9F7B6', objectIds: [n1.id] },
          { label: 'Collab', color: '#E4ECFF', objectIds: [n2.id, n3.id] },
        ],
      },
      'u1'
    );

    expect(frameIds).toHaveLength(2);
    expect(movedIds).toHaveLength(3);
    expect(getObject(doc, n1.id)?.text).toBe('AI clustering idea');
    expect(getObject(doc, n2.id)?.text).toBe('Live cursor sync');
    expect(getObject(doc, n3.id)?.text).toBe('Offline sync support');
    expect(listObjects(doc).filter((o) => o.type === 'frame')).toHaveLength(2);
  });

  it('applies deterministic diagram layout with connected edges', () => {
    const doc = createBoardDoc();
    const created = applyDiagramToDoc(
      doc,
      {
        title: 'Auth Flow',
        nodes: [
          { id: 'a', label: 'Login', type: 'ellipse' },
          { id: 'b', label: 'Verify', type: 'rect' },
          { id: 'c', label: 'Token', type: 'ellipse' },
        ],
        edges: [
          { from: 'a', to: 'b', label: 'POST' },
          { from: 'b', to: 'c', label: 'ok' },
        ],
      },
      { x: 0, y: 0 },
      'u1'
    );

    expect(created.filter((o) => o.type === 'frame')).toHaveLength(1);
    expect(created.filter((o) => o.type === 'connector')).toHaveLength(2);
    expect(created.filter((o) => o.type === 'rect' || o.type === 'ellipse')).toHaveLength(3);
  });

  it('supports comments, replies, and resolve toggles', () => {
    const doc = createBoardDoc();
    const root = addComment(doc, {
      objectId: null,
      parentId: null,
      authorId: 'u1',
      authorName: 'Alice',
      authorColor: '#2557FF',
      text: 'Should we ship this?',
    });
    addComment(doc, {
      objectId: null,
      parentId: root.id,
      authorId: 'u2',
      authorName: 'Bob',
      authorColor: '#FF5D47',
      text: 'Yes!',
    });

    expect(listComments(doc)).toHaveLength(2);
    expect(resolveComment(doc, root.id, true)).toBe(true);
    expect(listComments(doc).find((c) => c.id === root.id)?.resolved).toBe(true);
  });

  it('synchronizes comment mention IDs through Yjs updates', () => {
    const authorDoc = createBoardDoc();
    const collaboratorDoc = createBoardDoc();
    const comment = addComment(authorDoc, {
      objectId: null,
      parentId: null,
      mentionedUserIds: ['user-2'],
      authorId: 'user-1',
      authorName: 'Alice',
      authorColor: '#2557FF',
      text: '@Bob please review this',
    });

    Y.applyUpdate(collaboratorDoc, Y.encodeStateAsUpdate(authorDoc));

    expect(listComments(collaboratorDoc)).toContainEqual(comment);
  });

  it('handles 2,000 board objects efficiently', () => {
    const doc = createBoardDoc();
    const start = performance.now();
    doc.transact(() => {
      for (let i = 0; i < 2000; i++) {
        createObject(
          doc,
          {
            type: 'sticky',
            x: (i % 50) * 240,
            y: Math.floor(i / 50) * 190,
            w: 220,
            h: 170,
            text: `Sticky #${i}`,
          },
          'bench'
        );
      }
    });
    const listStart = performance.now();
    const all = listObjects(doc);
    const elapsed = performance.now() - start;
    const listMs = performance.now() - listStart;
    expect(all).toHaveLength(2000);
    expect(listMs).toBeLessThan(250);
    console.log(`[bench] 2000 objects created+serialized in ${elapsed.toFixed(1)}ms (read: ${listMs.toFixed(1)}ms)`);
  });
});
