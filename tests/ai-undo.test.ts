import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createBoardDoc, createObject, getObjectsMap, listObjects, updateObject } from '@mirro/board-model';
import { attachAiUndo } from '../apps/web/src/collaboration/aiUndo.js';

describe('AI apply undo/redo', () => {
  it('undoes and redoes AI changes as Yjs edits without overwriting concurrent field changes', () => {
    const doc = createBoardDoc();
    const note = createObject(
      doc,
      { type: 'sticky', x: 0, y: 0, w: 200, h: 150, text: 'Original note' },
      'owner'
    );
    const trackedOrigins = new Set<unknown>(['local-ui']);
    const undoManager = new Y.UndoManager(
      [getObjectsMap(doc), doc.getMap('aiUndoMarkers')],
      { trackedOrigins, captureTimeout: 400 }
    );
    const aiUndo = attachAiUndo(doc, undoManager, trackedOrigins);
    const before = listObjects(doc);
    const frame = createObject(
      doc,
      { type: 'frame', x: 250, y: 0, w: 300, h: 240, text: 'AI cluster' },
      'owner',
      'ai-cluster'
    );
    updateObject(doc, note.id, { x: 300, parentId: frame.id }, 'ai-cluster');
    const after = listObjects(doc);

    aiUndo.register({ id: 'ai-job', before, after });
    updateObject(doc, note.id, { text: 'Concurrent collaborator edit' }, 'remote-client');

    undoManager.undo();
    expect(listObjects(doc)).toHaveLength(1);
    expect(listObjects(doc)[0]).toMatchObject({ id: note.id, x: 0, text: 'Concurrent collaborator edit' });
    expect(listObjects(doc)[0].parentId).toBeUndefined();
    expect(undoManager.redoStack[0]?.meta.get('aiCommandId')).toBe('ai-job');

    undoManager.redo();
    expect(listObjects(doc)).toHaveLength(2);
    expect(listObjects(doc).find((object) => object.id === note.id)).toMatchObject({
      x: 300,
      text: 'Concurrent collaborator edit',
      parentId: frame.id,
    });
    expect(listObjects(doc).find((object) => object.id === frame.id)?.text).toBe('AI cluster');

    aiUndo.destroy();
    undoManager.destroy();
    doc.destroy();
  });
});
