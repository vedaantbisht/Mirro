import { describe, expect, it } from 'vitest';
import { createBoardDoc, createObject, listObjects } from '@mirro/board-model';
import { hitTestConnectorHandle, hitTestObject } from './renderer';

describe('canvas connector interactions', () => {
  it('hit-tests all six supported object types for selection', () => {
    const doc = createBoardDoc();
    const types = ['sticky', 'rect', 'ellipse', 'text', 'frame', 'connector'] as const;
    const objects = types.map((type, index) => {
      const x = index * 250;
      return createObject(doc, {
        type,
        x,
        y: 0,
        w: 200,
        h: 120,
        text: '',
        ...(type === 'connector'
          ? { fromX: x, fromY: 60, toX: x + 200, toY: 60 }
          : {}),
      });
    });

    expect(hitTestObject(100, 60, listObjects(doc))?.id).toBe(objects[0].id);
    expect(hitTestObject(350, 60, listObjects(doc))?.id).toBe(objects[1].id);
    expect(hitTestObject(600, 60, listObjects(doc))?.id).toBe(objects[2].id);
    expect(hitTestObject(850, 60, listObjects(doc))?.id).toBe(objects[3].id);
    expect(hitTestObject(1005, 0, listObjects(doc))?.id).toBe(objects[4].id);
    expect(hitTestObject(1375, 60, listObjects(doc))?.id).toBe(objects[5].id);
  });

  it('selects connector lines and exposes draggable endpoints', () => {
    const doc = createBoardDoc();
    const from = createObject(doc, { type: 'rect', x: 0, y: 0, w: 100, h: 100, text: '' });
    const to = createObject(doc, { type: 'ellipse', x: 400, y: 0, w: 100, h: 100, text: '' });
    const connector = createObject(doc, {
      type: 'connector',
      x: 100,
      y: 50,
      w: 300,
      h: 1,
      text: '',
      fromId: from.id,
      toId: to.id,
      fromX: 100,
      fromY: 50,
      toX: 400,
      toY: 50,
    });
    const objects = listObjects(doc);

    expect(hitTestObject(250, 50, objects)?.id).toBe(connector.id);
    expect(hitTestConnectorHandle(100, 50, connector, objects, 1)).toBe('from');
    expect(hitTestConnectorHandle(400, 50, connector, objects, 1)).toBe('to');
  });
});
