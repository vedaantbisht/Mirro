import * as Y from 'yjs';
import type {
  BoardComment,
  BoardObject,
  BoardObjectType,
  ClusterResult,
  CreateBoardObjectInput,
  DiagramResult,
  UpdateBoardObjectInput,
} from '@mirro/shared';

export const OBJECTS_MAP_KEY = 'objects';
export const COMMENTS_MAP_KEY = 'comments';
export const METADATA_MAP_KEY = 'metadata';

export const DEFAULT_COLORS_BY_TYPE: Record<BoardObjectType, string> = {
  sticky: '#FFE66D',
  rect: '#FCF9F3',
  ellipse: '#A9C4FF',
  text: '#171614',
  connector: '#171614',
  frame: '#EFE9DD',
};

export const DEFAULT_DIMENSIONS_BY_TYPE: Record<BoardObjectType, { w: number; h: number }> = {
  sticky: { w: 220, h: 170 },
  rect: { w: 200, h: 120 },
  ellipse: { w: 160, h: 120 },
  text: { w: 240, h: 52 },
  connector: { w: 160, h: 24 },
  frame: { w: 560, h: 380 },
};

export function generateId(prefix = 'obj'): string {
  const random = Math.random().toString(36).slice(2, 10);
  const ts = Date.now().toString(36);
  return `${prefix}_${ts}_${random}`;
}

export function createBoardDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap(OBJECTS_MAP_KEY);
  doc.getMap(COMMENTS_MAP_KEY);
  doc.getMap(METADATA_MAP_KEY);
  return doc;
}

export function getObjectsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap(OBJECTS_MAP_KEY) as Y.Map<Y.Map<unknown>>;
}

export function getCommentsMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap(COMMENTS_MAP_KEY) as Y.Map<Y.Map<unknown>>;
}

export function getMetadataMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap(METADATA_MAP_KEY);
}

function readYText(value: unknown): string {
  if (value instanceof Y.Text) {
    return value.toString();
  }
  if (typeof value === 'string') {
    return value;
  }
  return '';
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item: unknown): item is string => typeof item === 'string') : [];
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function serializeObjectMap(ymap: Y.Map<unknown>, fallbackId: string): BoardObject {
  const id = typeof ymap.get('id') === 'string' ? (ymap.get('id') as string) : fallbackId;
  const rawType = ymap.get('type');
  const type: BoardObjectType =
    rawType === 'sticky' ||
    rawType === 'rect' ||
    rawType === 'ellipse' ||
    rawType === 'text' ||
    rawType === 'connector' ||
    rawType === 'frame'
      ? rawType
      : 'sticky';

  const dims = DEFAULT_DIMENSIONS_BY_TYPE[type];
  const obj: BoardObject = {
    id,
    type,
    x: readNumber(ymap.get('x'), 0),
    y: readNumber(ymap.get('y'), 0),
    w: Math.max(1, readNumber(ymap.get('w'), dims.w)),
    h: Math.max(1, readNumber(ymap.get('h'), dims.h)),
    text: readYText(ymap.get('text')),
    color: typeof ymap.get('color') === 'string' ? (ymap.get('color') as string) : DEFAULT_COLORS_BY_TYPE[type],
    createdAt: typeof ymap.get('createdAt') === 'string' ? (ymap.get('createdAt') as string) : new Date(0).toISOString(),
    updatedAt: typeof ymap.get('updatedAt') === 'string' ? (ymap.get('updatedAt') as string) : new Date(0).toISOString(),
    createdBy: typeof ymap.get('createdBy') === 'string' ? (ymap.get('createdBy') as string) : 'system',
  };

  const optStr = ['fromId', 'toId', 'strokeColor', 'label', 'parentId'] as const;
  for (const key of optStr) {
    const val = ymap.get(key);
    if (typeof val === 'string' && val.length > 0) {
      obj[key] = val;
    }
  }
  const optNum = [
    'fromX',
    'fromY',
    'fromOffsetX',
    'fromOffsetY',
    'toX',
    'toY',
    'toOffsetX',
    'toOffsetY',
    'fontSize',
    'zIndex',
  ] as const;
  for (const key of optNum) {
    const val = ymap.get(key);
    if (typeof val === 'number' && Number.isFinite(val)) {
      obj[key] = val;
    }
  }
  return obj;
}

export function listObjects(doc: Y.Doc): BoardObject[] {
  const map = getObjectsMap(doc);
  const result: BoardObject[] = [];
  map.forEach((value, key) => {
    if (value instanceof Y.Map) {
      result.push(serializeObjectMap(value, key));
    }
  });
  result.sort((a, b) => {
    const za = a.zIndex ?? (a.type === 'frame' ? -100 : 0);
    const zb = b.zIndex ?? (b.type === 'frame' ? -100 : 0);
    if (za !== zb) return za - zb;
    return a.createdAt.localeCompare(b.createdAt);
  });
  return result;
}

export function getObject(doc: Y.Doc, id: string): BoardObject | null {
  const map = getObjectsMap(doc);
  const entry = map.get(id);
  if (!(entry instanceof Y.Map)) return null;
  return serializeObjectMap(entry, id);
}

function setYTextContent(ymap: Y.Map<unknown>, text: string): void {
  const existing = ymap.get('text');
  if (existing instanceof Y.Text) {
    const current = existing.toString();
    if (current !== text) {
      existing.delete(0, existing.length);
      if (text.length > 0) existing.insert(0, text);
    }
  } else {
    const ytext = new Y.Text();
    if (text.length > 0) ytext.insert(0, text);
    ymap.set('text', ytext);
  }
}

export function createObject(
  doc: Y.Doc,
  input: CreateBoardObjectInput,
  createdBy = 'anonymous',
  origin?: unknown
): BoardObject {
  const id = input.id ?? generateId(input.type);
  const now = new Date().toISOString();
  const dims = DEFAULT_DIMENSIONS_BY_TYPE[input.type];
  const color = input.color ?? DEFAULT_COLORS_BY_TYPE[input.type];

  doc.transact(() => {
    const map = getObjectsMap(doc);
    const ymap = new Y.Map<unknown>();
    ymap.set('id', id);
    ymap.set('type', input.type);
    ymap.set('x', input.x);
    ymap.set('y', input.y);
    ymap.set('w', input.w ?? dims.w);
    ymap.set('h', input.h ?? dims.h);
    ymap.set('color', color);
    ymap.set('createdAt', now);
    ymap.set('updatedAt', now);
    ymap.set('createdBy', createdBy);

    const ytext = new Y.Text();
    if (input.text) ytext.insert(0, input.text);
    ymap.set('text', ytext);

    if (input.fromId !== undefined) ymap.set('fromId', input.fromId);
    if (input.toId !== undefined) ymap.set('toId', input.toId);
    if (input.fromX !== undefined) ymap.set('fromX', input.fromX);
    if (input.fromY !== undefined) ymap.set('fromY', input.fromY);
    if (input.fromOffsetX !== undefined) ymap.set('fromOffsetX', input.fromOffsetX);
    if (input.fromOffsetY !== undefined) ymap.set('fromOffsetY', input.fromOffsetY);
    if (input.toX !== undefined) ymap.set('toX', input.toX);
    if (input.toY !== undefined) ymap.set('toY', input.toY);
    if (input.toOffsetX !== undefined) ymap.set('toOffsetX', input.toOffsetX);
    if (input.toOffsetY !== undefined) ymap.set('toOffsetY', input.toOffsetY);
    if (input.strokeColor !== undefined) ymap.set('strokeColor', input.strokeColor);
    if (input.fontSize !== undefined) ymap.set('fontSize', input.fontSize);
    if (input.label !== undefined) ymap.set('label', input.label);
    if (input.parentId !== undefined) ymap.set('parentId', input.parentId);
    if (input.zIndex !== undefined) {
      ymap.set('zIndex', input.zIndex);
    } else if (input.type === 'frame') {
      ymap.set('zIndex', -100);
    }

    map.set(id, ymap);
  }, origin);

  return getObject(doc, id)!;
}

export function updateObject(
  doc: Y.Doc,
  id: string,
  patch: UpdateBoardObjectInput,
  origin?: unknown
): BoardObject | null {
  const map = getObjectsMap(doc);
  const entry = map.get(id);
  if (!(entry instanceof Y.Map)) return null;

  const now = new Date().toISOString();
  doc.transact(() => {
    if (patch.type !== undefined) entry.set('type', patch.type);
    if (patch.x !== undefined) entry.set('x', patch.x);
    if (patch.y !== undefined) entry.set('y', patch.y);
    if (patch.w !== undefined) entry.set('w', Math.max(1, patch.w));
    if (patch.h !== undefined) entry.set('h', Math.max(1, patch.h));
    if (patch.color !== undefined) entry.set('color', patch.color);
    if (patch.text !== undefined) setYTextContent(entry, patch.text);

    const nullableFields = [
      'fromId',
      'toId',
      'fromX',
      'fromY',
      'fromOffsetX',
      'fromOffsetY',
      'toX',
      'toY',
      'toOffsetX',
      'toOffsetY',
      'strokeColor',
      'fontSize',
      'label',
      'parentId',
      'zIndex',
    ] as const;

    for (const field of nullableFields) {
      if (field in patch) {
        const val = patch[field];
        if (val === null) {
          entry.delete(field);
        } else if (val !== undefined) {
          entry.set(field, val);
        }
      }
    }

    entry.set('updatedAt', now);
  }, origin);

  return getObject(doc, id);
}

export function deleteObject(doc: Y.Doc, id: string, origin?: unknown): boolean {
  const map = getObjectsMap(doc);
  if (!map.has(id)) return false;
  doc.transact(() => {
    map.delete(id);
    // Detach connectors referencing the deleted object
    map.forEach((value) => {
      if (value instanceof Y.Map && value.get('type') === 'connector') {
        if (value.get('fromId') === id) value.delete('fromId');
        if (value.get('toId') === id) value.delete('toId');
      }
    });
  }, origin);
  return true;
}

export function moveObjects(
  doc: Y.Doc,
  moves: Array<{ id: string; x: number; y: number }>,
  origin?: unknown
): void {
  const objectsById = new Map(listObjects(doc).map((object) => [object.id, object]));
  const moveById = new Map(moves.map((move) => [move.id, move]));

  doc.transact(() => {
    for (const move of moves) {
      const object = objectsById.get(move.id);
      if (!object) continue;

      const dx = move.x - object.x;
      const dy = move.y - object.y;
      const patch: UpdateBoardObjectInput = { x: move.x, y: move.y };
      if (object.type === 'connector') {
        const fromObject = object.fromId ? objectsById.get(object.fromId) : undefined;
        const toObject = object.toId ? objectsById.get(object.toId) : undefined;
        const fromMove = object.fromId ? moveById.get(object.fromId) : undefined;
        const toMove = object.toId ? moveById.get(object.toId) : undefined;

        if (fromObject) {
          patch.fromOffsetX = (object.fromOffsetX ?? 0) + dx - (fromMove ? fromMove.x - fromObject.x : 0);
          patch.fromOffsetY = (object.fromOffsetY ?? 0) + dy - (fromMove ? fromMove.y - fromObject.y : 0);
        } else {
          patch.fromX = (object.fromX ?? object.x) + dx;
          patch.fromY = (object.fromY ?? object.y) + dy;
        }

        if (toObject) {
          patch.toOffsetX = (object.toOffsetX ?? 0) + dx - (toMove ? toMove.x - toObject.x : 0);
          patch.toOffsetY = (object.toOffsetY ?? 0) + dy - (toMove ? toMove.y - toObject.y : 0);
        } else {
          patch.toX = (object.toX ?? object.x + object.w) + dx;
          patch.toY = (object.toY ?? object.y + object.h) + dy;
        }
      }

      updateObject(doc, move.id, patch, origin);
    }
  }, origin);
}

export function resizeConnectorEndpoint(
  doc: Y.Doc,
  id: string,
  endpoint: 'from' | 'to',
  x: number,
  y: number,
  origin?: unknown
): BoardObject | null {
  const objectsById = new Map(listObjects(doc).map((object) => [object.id, object]));
  const connector = objectsById.get(id);
  if (!connector || connector.type !== 'connector') return null;

  const current = getConnectorEndpoints(connector, objectsById);
  const isFrom = endpoint === 'from';
  const linkedId = isFrom ? connector.fromId : connector.toId;
  const linkedObject = linkedId ? objectsById.get(linkedId) : undefined;
  const currentX = isFrom ? current.x1 : current.x2;
  const currentY = isFrom ? current.y1 : current.y2;
  const patch: UpdateBoardObjectInput = {};
  let nextConnector: BoardObject;
  if (linkedObject && isFrom) {
    patch.fromOffsetX = (connector.fromOffsetX ?? 0) + x - currentX;
    patch.fromOffsetY = (connector.fromOffsetY ?? 0) + y - currentY;
    nextConnector = {
      ...connector,
      fromOffsetX: patch.fromOffsetX,
      fromOffsetY: patch.fromOffsetY,
    };
  } else if (linkedObject) {
    patch.toOffsetX = (connector.toOffsetX ?? 0) + x - currentX;
    patch.toOffsetY = (connector.toOffsetY ?? 0) + y - currentY;
    nextConnector = {
      ...connector,
      toOffsetX: patch.toOffsetX,
      toOffsetY: patch.toOffsetY,
    };
  } else if (isFrom) {
    patch.fromX = x;
    patch.fromY = y;
    nextConnector = { ...connector, fromX: x, fromY: y };
  } else {
    patch.toX = x;
    patch.toY = y;
    nextConnector = { ...connector, toX: x, toY: y };
  }
  const nextEndpoints = getConnectorEndpoints(nextConnector, objectsById);
  patch.x = Math.min(nextEndpoints.x1, nextEndpoints.x2);
  patch.y = Math.min(nextEndpoints.y1, nextEndpoints.y2);
  patch.w = Math.max(1, Math.abs(nextEndpoints.x2 - nextEndpoints.x1));
  patch.h = Math.max(1, Math.abs(nextEndpoints.y2 - nextEndpoints.y1));
  return updateObject(doc, id, patch, origin);
}

export function deleteObjects(doc: Y.Doc, ids: string[], origin?: unknown): number {
  const map = getObjectsMap(doc);
  const idSet = new Set(ids);
  let deleted = 0;
  doc.transact(() => {
    for (const id of idSet) {
      if (map.has(id)) {
        map.delete(id);
        deleted++;
      }
    }
    map.forEach((value) => {
      if (value instanceof Y.Map && value.get('type') === 'connector') {
        const fromId = value.get('fromId');
        const toId = value.get('toId');
        if (typeof fromId === 'string' && idSet.has(fromId)) value.delete('fromId');
        if (typeof toId === 'string' && idSet.has(toId)) value.delete('toId');
      }
    });
  }, origin);
  return deleted;
}

export function listComments(doc: Y.Doc): BoardComment[] {
  const map = getCommentsMap(doc);
  const items: BoardComment[] = [];
  map.forEach((value, key) => {
    if (value instanceof Y.Map) {
      items.push({
        id: typeof value.get('id') === 'string' ? (value.get('id') as string) : key,
        objectId: typeof value.get('objectId') === 'string' ? (value.get('objectId') as string) : null,
        parentId: typeof value.get('parentId') === 'string' ? (value.get('parentId') as string) : null,
        mentionedUserIds: readStringArray(value.get('mentionedUserIds')),
        authorId: typeof value.get('authorId') === 'string' ? (value.get('authorId') as string) : 'anonymous',
        authorName: typeof value.get('authorName') === 'string' ? (value.get('authorName') as string) : 'Collaborator',
        authorColor: typeof value.get('authorColor') === 'string' ? (value.get('authorColor') as string) : '#2557FF',
        text: readYText(value.get('text')),
        createdAt: typeof value.get('createdAt') === 'string' ? (value.get('createdAt') as string) : new Date(0).toISOString(),
        resolved: value.get('resolved') === true,
      });
    }
  });
  items.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  return items;
}

export function addComment(
  doc: Y.Doc,
  input: Omit<BoardComment, 'id' | 'createdAt' | 'resolved' | 'mentionedUserIds'> & {
    id?: string;
    mentionedUserIds?: string[];
  },
  origin?: unknown
): BoardComment {
  const id = input.id ?? generateId('cmt');
  const now = new Date().toISOString();
  doc.transact(() => {
    const map = getCommentsMap(doc);
    const ymap = new Y.Map<unknown>();
    ymap.set('id', id);
    ymap.set('objectId', input.objectId ?? null);
    ymap.set('parentId', input.parentId ?? null);
    ymap.set('mentionedUserIds', [...new Set(input.mentionedUserIds ?? [])]);
    ymap.set('authorId', input.authorId);
    ymap.set('authorName', input.authorName);
    ymap.set('authorColor', input.authorColor);
    ymap.set('text', input.text);
    ymap.set('createdAt', now);
    ymap.set('resolved', false);
    map.set(id, ymap);
  }, origin);

  return {
    id,
    objectId: input.objectId ?? null,
    parentId: input.parentId ?? null,
    mentionedUserIds: [...new Set(input.mentionedUserIds ?? [])],
    authorId: input.authorId,
    authorName: input.authorName,
    authorColor: input.authorColor,
    text: input.text,
    createdAt: now,
    resolved: false,
  };
}

export function resolveComment(doc: Y.Doc, id: string, resolved: boolean, origin?: unknown): boolean {
  const map = getCommentsMap(doc);
  const entry = map.get(id);
  if (!(entry instanceof Y.Map)) return false;
  doc.transact(() => {
    entry.set('resolved', resolved);
  }, origin);
  return true;
}

/**
 * Forward compensating restore: applies a single Yjs transaction that reconciles
 * the active Y.Doc to match a target snapshot WITHOUT replacing the Y.Doc instance.
 * A supplied restore-start state preserves changes received while checkpoint I/O is in flight.
 */
export function restoreSnapshotState(
  activeDoc: Y.Doc,
  targetSnapshotUpdate: Uint8Array,
  origin = 'restore',
  restoreStartedState?: Uint8Array
): { added: number; updated: number; removed: number } {
  const targetDoc = new Y.Doc();
  Y.applyUpdate(targetDoc, targetSnapshotUpdate);
  const baselineDoc = restoreStartedState ? new Y.Doc() : null;
  if (baselineDoc && restoreStartedState) {
    Y.applyUpdate(baselineDoc, restoreStartedState);
  }

  const targetObjects = listObjects(targetDoc);
  const targetObjMap = new Map(targetObjects.map((o) => [o.id, o]));
  const baselineObjMap = new Map(
    (baselineDoc ? listObjects(baselineDoc) : []).map((o) => [o.id, o])
  );
  const baselineComments = new Map(
    (baselineDoc ? listComments(baselineDoc) : []).map((c) => [c.id, c])
  );
  const currentObjects = new Map(listObjects(activeDoc).map((o) => [o.id, o]));
  const currentComments = new Map(listComments(activeDoc).map((c) => [c.id, c]));
  const currentObjMap = getObjectsMap(activeDoc);
  let added = 0;
  let updated = 0;
  let removed = 0;

  activeDoc.transact(() => {
    const existingKeys = Array.from(currentObjMap.keys());
    for (const key of existingKeys) {
      if (!targetObjMap.has(key)) {
        const baseline = baselineObjMap.get(key);
        const current = currentObjects.get(key);
        if (baselineDoc && (!baseline || !current || !sameBoardObject(current, baseline))) {
          continue;
        }
        currentObjMap.delete(key);
        removed++;
      }
    }

    for (const [id, target] of targetObjMap.entries()) {
      const existing = currentObjMap.get(id);
      const baseline = baselineObjMap.get(id);
      const current = currentObjects.get(id);
      if (baselineDoc && ((baseline && !current) || (!baseline && current))) {
        continue;
      }

      if (!(existing instanceof Y.Map)) {
        const ymap = new Y.Map<unknown>();
        ymap.set('id', target.id);
        for (const field of objectRestoreFields) {
          setSnapshotObjectField(ymap, field, target[field]);
        }
        ymap.set('updatedAt', new Date().toISOString());
        currentObjMap.set(id, ymap);
        added++;
      } else {
        let objectChanged = false;
        for (const field of objectRestoreFields) {
          if (baseline && current && !sameRestoreValue(current[field], baseline[field])) {
            continue;
          }
          if (!sameRestoreValue(current?.[field], target[field])) objectChanged = true;
          setSnapshotObjectField(existing, field, target[field]);
        }
        if (objectChanged) {
          if (!baseline || !current || sameRestoreValue(current.updatedAt, baseline.updatedAt)) {
            existing.set('updatedAt', new Date().toISOString());
          }
          updated++;
        }
      }
    }

    const targetComments = listComments(targetDoc);
    const targetCmtMap = new Map(targetComments.map((c) => [c.id, c]));
    const currentCmtMap = getCommentsMap(activeDoc);
    for (const key of Array.from(currentCmtMap.keys())) {
      if (!targetCmtMap.has(key)) {
        const baseline = baselineComments.get(key);
        const current = currentComments.get(key);
        if (baselineDoc && (!baseline || !current || !sameBoardComment(current, baseline))) {
          continue;
        }
        currentCmtMap.delete(key);
      }
    }
    for (const [id, c] of targetCmtMap.entries()) {
      const existing = currentCmtMap.get(id);
      const baseline = baselineComments.get(id);
      const current = currentComments.get(id);
      if (baselineDoc && ((baseline && !current) || (!baseline && current))) {
        continue;
      }
      if (!(existing instanceof Y.Map)) {
        const ymap = new Y.Map<unknown>();
        ymap.set('id', c.id);
        for (const field of commentRestoreFields) {
          const value = c[field];
          ymap.set(field, Array.isArray(value) ? [...value] : value);
        }
        currentCmtMap.set(id, ymap);
      } else {
        for (const field of commentRestoreFields) {
          if (baseline && current && !sameRestoreValue(current[field], baseline[field])) {
            continue;
          }
          const value = c[field];
          existing.set(field, Array.isArray(value) ? [...value] : value);
        }
      }
    }
  }, origin);

  targetDoc.destroy();
  baselineDoc?.destroy();
  return { added, updated, removed };
}

function sameRestoreValue(left: unknown, right: unknown): boolean {
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
  return Object.is(left, right);
}

function sameBoardObject(left: BoardObject, right: BoardObject): boolean {
  return (
    sameRestoreValue(left.updatedAt, right.updatedAt) &&
    objectRestoreFields.every((field) => sameRestoreValue(left[field], right[field]))
  );
}

function sameBoardComment(left: BoardComment, right: BoardComment): boolean {
  return commentRestoreFields.every((field) => sameRestoreValue(left[field], right[field]));
}

function setSnapshotObjectField(
  ymap: Y.Map<unknown>,
  field: (typeof objectRestoreFields)[number],
  value: unknown
): void {
  if (field === 'text') {
    setYTextContent(ymap, typeof value === 'string' ? value : '');
  } else if (value === undefined) {
    ymap.delete(field);
  } else {
    ymap.set(field, value);
  }
}

const objectRestoreFields = [
  'type',
  'x',
  'y',
  'w',
  'h',
  'text',
  'color',
  'createdAt',
  'createdBy',
  'fromId',
  'toId',
  'fromX',
  'fromY',
  'toX',
  'toY',
  'strokeColor',
  'fontSize',
  'label',
  'parentId',
  'zIndex',
] as const;

const commentRestoreFields = [
  'objectId',
  'parentId',
  'mentionedUserIds',
  'authorId',
  'authorName',
  'authorColor',
  'text',
  'createdAt',
  'resolved',
] as const;

/**
 * Deterministic layered layout for text-to-diagram results.
 * Creates shapes and connected edges inside a single Yjs transaction.
 */
export function applyDiagramToDoc(
  doc: Y.Doc,
  diagram: DiagramResult,
  originPoint: { x: number; y: number },
  createdBy: string,
  origin = 'ai-diagram'
): BoardObject[] {
  const nodeIds = new Set(diagram.nodes.map((n) => n.id));
  const adjacency = new Map<string, string[]>();
  const inDegree = new Map<string, number>();

  for (const n of diagram.nodes) {
    adjacency.set(n.id, []);
    inDegree.set(n.id, 0);
  }
  for (const e of diagram.edges) {
    if (nodeIds.has(e.from) && nodeIds.has(e.to) && e.from !== e.to) {
      adjacency.get(e.from)!.push(e.to);
      inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    }
  }

  // BFS topological layering
  const level = new Map<string, number>();
  const queue: string[] = [];
  for (const n of diagram.nodes) {
    if ((inDegree.get(n.id) ?? 0) === 0) {
      queue.push(n.id);
      level.set(n.id, 0);
    }
  }
  while (queue.length > 0) {
    const curr = queue.shift()!;
    const currLvl = level.get(curr) ?? 0;
    for (const next of adjacency.get(curr) ?? []) {
      const nextLvl = Math.max(level.get(next) ?? 0, currLvl + 1);
      if (nextLvl < diagram.nodes.length) {
        level.set(next, nextLvl);
      }
      inDegree.set(next, (inDegree.get(next) ?? 1) - 1);
      if ((inDegree.get(next) ?? 0) <= 0) {
        queue.push(next);
      }
    }
  }
  // Any nodes in cycles get placed deterministically
  diagram.nodes.forEach((n, idx) => {
    if (!level.has(n.id)) level.set(n.id, idx % 3);
  });

  const layers = new Map<number, typeof diagram.nodes>();
  for (const n of diagram.nodes) {
    const lvl = level.get(n.id) ?? 0;
    if (!layers.has(lvl)) layers.set(lvl, []);
    layers.get(lvl)!.push(n);
  }

  const NODE_W = 210;
  const NODE_H = 104;
  const COL_GAP = 100;
  const ROW_GAP = 64;
  const PADDING = 48;

  const sortedLayers = Array.from(layers.keys()).sort((a, b) => a - b);
  const maxRows = Math.max(1, ...Array.from(layers.values()).map((l) => l.length));
  const totalW = sortedLayers.length * NODE_W + Math.max(0, sortedLayers.length - 1) * COL_GAP + PADDING * 2;
  const totalH = maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP + PADDING * 2 + 40;

  const created: BoardObject[] = [];
  const nodeIdMap = new Map<string, string>();
  const palette = ['#FCF9F3', '#C8F135', '#A9C4FF', '#FFE66D', '#7CE8C4', '#FFB578'];

  doc.transact(() => {
    // Enclosing frame
    const frameObj = createObject(
      doc,
      {
        type: 'frame',
        x: originPoint.x,
        y: originPoint.y,
        w: totalW,
        h: totalH,
        text: diagram.title,
        label: diagram.title,
        color: '#EFE9DD',
        zIndex: -80,
      },
      createdBy,
      origin
    );
    created.push(frameObj);

    for (const lvl of sortedLayers) {
      const nodesInLayer = layers.get(lvl)!;
      const layerHeight = nodesInLayer.length * NODE_H + Math.max(0, nodesInLayer.length - 1) * ROW_GAP;
      const startY = originPoint.y + PADDING + 32 + (totalH - PADDING * 2 - 40 - layerHeight) / 2;

      nodesInLayer.forEach((node, rowIdx) => {
        const x = originPoint.x + PADDING + lvl * (NODE_W + COL_GAP);
        const y = startY + rowIdx * (NODE_H + ROW_GAP);
        const color = node.color ?? palette[lvl % palette.length];
        const boardObj = createObject(
          doc,
          {
            type: node.type,
            x: Math.round(x),
            y: Math.round(y),
            w: NODE_W,
            h: NODE_H,
            text: node.label,
            color,
            parentId: frameObj.id,
            zIndex: 10,
          },
          createdBy,
          origin
        );
        nodeIdMap.set(node.id, boardObj.id);
        created.push(boardObj);
      });
    }

    for (const edge of diagram.edges) {
      const fromBoardId = nodeIdMap.get(edge.from);
      const toBoardId = nodeIdMap.get(edge.to);
      if (!fromBoardId || !toBoardId) continue;
      const fromObj = getObject(doc, fromBoardId);
      const toObj = getObject(doc, toBoardId);
      if (!fromObj || !toObj) continue;

      const fx = fromObj.x + fromObj.w;
      const fy = fromObj.y + fromObj.h / 2;
      const tx = toObj.x;
      const ty = toObj.y + toObj.h / 2;

      const conn = createObject(
        doc,
        {
          type: 'connector',
          x: Math.min(fx, tx),
          y: Math.min(fy, ty),
          w: Math.max(20, Math.abs(tx - fx)),
          h: Math.max(20, Math.abs(ty - fy)),
          fromId: fromBoardId,
          toId: toBoardId,
          fromX: fx,
          fromY: fy,
          toX: tx,
          toY: ty,
          text: edge.label ?? '',
          color: '#171614',
          strokeColor: '#171614',
          zIndex: 5,
        },
        createdBy,
        origin
      );
      created.push(conn);
    }
  }, origin);

  return created;
}

/**
 * Groups selected sticky notes into labeled frames while keeping EVERY original
 * object intact (updates x/y positions and wraps in frames).
 */
export function applyClustersToDoc(
  doc: Y.Doc,
  result: ClusterResult,
  createdBy: string,
  origin = 'ai-cluster'
): { frameIds: string[]; movedIds: string[] } {
  const existingObjects = listObjects(doc);
  const byId = new Map(existingObjects.map((o) => [o.id, o]));

  // Anchor near top-left of the selected notes
  const referenced = result.clusters
    .flatMap((c) => c.objectIds)
    .map((id) => byId.get(id))
    .filter((o): o is BoardObject => Boolean(o));

  const baseX = referenced.length > 0 ? Math.min(...referenced.map((o) => o.x)) : 80;
  const baseY = referenced.length > 0 ? Math.min(...referenced.map((o) => o.y)) : 80;

  const NOTE_W = 220;
  const NOTE_H = 165;
  const GAP = 22;
  const PAD = 34;
  const COLS = 2;
  const FRAME_GAP = 48;

  const frameIds: string[] = [];
  const movedIds: string[] = [];
  let cursorX = baseX;

  doc.transact(() => {
    for (const cluster of result.clusters) {
      const notes = cluster.objectIds.map((id) => byId.get(id)).filter((o): o is BoardObject => Boolean(o));
      if (notes.length === 0) continue;

      const cols = Math.min(COLS, notes.length);
      const rows = Math.ceil(notes.length / cols);
      const frameW = cols * NOTE_W + (cols - 1) * GAP + PAD * 2;
      const frameH = rows * NOTE_H + (rows - 1) * GAP + PAD * 2 + 44;

      const frame = createObject(
        doc,
        {
          type: 'frame',
          x: Math.round(cursorX),
          y: Math.round(baseY),
          w: frameW,
          h: frameH,
          text: cluster.label,
          label: cluster.label,
          color: cluster.color,
          zIndex: -50,
        },
        createdBy,
        origin
      );
      frameIds.push(frame.id);

      notes.forEach((note, idx) => {
        const col = idx % cols;
        const row = Math.floor(idx / cols);
        updateObject(
          doc,
          note.id,
          {
            x: Math.round(cursorX + PAD + col * (NOTE_W + GAP)),
            y: Math.round(baseY + PAD + 36 + row * (NOTE_H + GAP)),
            parentId: frame.id,
          },
          origin
        );
        movedIds.push(note.id);
      });

      cursorX += frameW + FRAME_GAP;
    }
  }, origin);

  return { frameIds, movedIds };
}

export function getConnectorEndpoints(
  conn: BoardObject,
  objectsById: Map<string, BoardObject>
): { x1: number; y1: number; x2: number; y2: number } {
  const fromObj = conn.fromId ? objectsById.get(conn.fromId) : undefined;
  const toObj = conn.toId ? objectsById.get(conn.toId) : undefined;
  const fromOffsetX = conn.fromOffsetX ?? 0;
  const fromOffsetY = conn.fromOffsetY ?? 0;
  const toOffsetX = conn.toOffsetX ?? 0;
  const toOffsetY = conn.toOffsetY ?? 0;

  const rawX1 = conn.fromX ?? conn.x;
  const rawY1 = conn.fromY ?? conn.y;
  const rawX2 = conn.toX ?? conn.x + conn.w;
  const rawY2 = conn.toY ?? conn.y + conn.h;
  const centerX1 = fromObj ? fromObj.x + fromObj.w / 2 : rawX1;
  const centerY1 = fromObj ? fromObj.y + fromObj.h / 2 : rawY1;
  const centerX2 = toObj ? toObj.x + toObj.w / 2 : rawX2;
  const centerY2 = toObj ? toObj.y + toObj.h / 2 : rawY2;
  const dx = centerX2 - centerX1;
  const dy = centerY2 - centerY1;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return {
      x1: (fromObj ? (dx >= 0 ? fromObj.x + fromObj.w : fromObj.x) : rawX1) + fromOffsetX,
      y1: (fromObj ? centerY1 : rawY1) + fromOffsetY,
      x2: (toObj ? (dx >= 0 ? toObj.x : toObj.x + toObj.w) : rawX2) + toOffsetX,
      y2: (toObj ? centerY2 : rawY2) + toOffsetY,
    };
  }

  return {
    x1: (fromObj ? centerX1 : rawX1) + fromOffsetX,
    y1: (fromObj ? (dy >= 0 ? fromObj.y + fromObj.h : fromObj.y) : rawY1) + fromOffsetY,
    x2: (toObj ? centerX2 : rawX2) + toOffsetX,
    y2: (toObj ? (dy >= 0 ? toObj.y : toObj.y + toObj.h) : rawY2) + toOffsetY,
  };
}

export function seedBoardTemplate(
  doc: Y.Doc,
  template: 'blank' | 'brainstorm' | 'product-sprint' | 'architecture',
  createdBy: string
): void {
  if (template === 'blank') return;

  doc.transact(() => {
    if (template === 'brainstorm') {
      const f1 = createObject(
        doc,
        { type: 'frame', x: -460, y: -220, w: 540, h: 420, text: 'Wild Ideas', label: 'Wild Ideas', color: '#EFE9DD' },
        createdBy
      );
      const f2 = createObject(
        doc,
        { type: 'frame', x: 140, y: -220, w: 540, h: 420, text: 'User Signals', label: 'User Signals', color: '#E8F0FF' },
        createdBy
      );
      createObject(doc, { type: 'sticky', x: -420, y: -150, w: 220, h: 165, text: 'AI clusters messy research notes with one shortcut', color: '#C8F135', parentId: f1.id }, createdBy);
      createObject(doc, { type: 'sticky', x: -180, y: -150, w: 220, h: 165, text: 'Live audio huddles pinned right inside frames', color: '#FFE66D', parentId: f1.id }, createdBy);
      createObject(doc, { type: 'sticky', x: -420, y: 35, w: 220, h: 150, text: 'Offline subway edits sync cleanly when back online', color: '#FF7D6B', parentId: f1.id }, createdBy);
      createObject(doc, { type: 'sticky', x: 180, y: -150, w: 220, h: 165, text: 'Users love seeing teammates move notes live', color: '#A9C4FF', parentId: f2.id }, createdBy);
      createObject(doc, { type: 'sticky', x: 420, y: -150, w: 220, h: 165, text: 'Should we support exporting frames as PNG?', color: '#FFB578', parentId: f2.id }, createdBy);
      createObject(doc, { type: 'sticky', x: 180, y: 35, w: 220, h: 150, text: 'Action: Ship version restore demo by Friday', color: '#7CE8C4', parentId: f2.id }, createdBy);
      createObject(doc, { type: 'text', x: -460, y: -290, w: 560, h: 48, text: 'Studio Brainstorm — Select notes and try AI Cluster', fontSize: 24, color: '#171614' }, createdBy);
    } else if (template === 'product-sprint') {
      const f = createObject(
        doc,
        { type: 'frame', x: -420, y: -200, w: 860, h: 410, text: '3-Day Sprint Flow', label: '3-Day Sprint Flow', color: '#EFE9DD' },
        createdBy
      );
      const n1 = createObject(doc, { type: 'rect', x: -380, y: -90, w: 210, h: 110, text: 'Day 1\nFoundation & Eval API', color: '#FFE66D', parentId: f.id }, createdBy);
      const n2 = createObject(doc, { type: 'rect', x: -100, y: -90, w: 210, h: 110, text: 'Day 2\nYjs + Live Cursors', color: '#C8F135', parentId: f.id }, createdBy);
      const n3 = createObject(doc, { type: 'rect', x: 180, y: -90, w: 210, h: 110, text: 'Day 3\nAI Studio & Polish', color: '#A9C4FF', parentId: f.id }, createdBy);
      createObject(doc, { type: 'connector', x: -170, y: -35, w: 70, h: 20, fromId: n1.id, toId: n2.id, color: '#171614', text: 'Next' }, createdBy);
      createObject(doc, { type: 'connector', x: 110, y: -35, w: 70, h: 20, fromId: n2.id, toId: n3.id, color: '#171614', text: 'Ship' }, createdBy);
      createObject(doc, { type: 'sticky', x: -380, y: 60, w: 220, h: 120, text: 'Decision: PostgreSQL stores Yjs updates + snapshots', color: '#7CE8C4', parentId: f.id }, createdBy);
      createObject(doc, { type: 'sticky', x: -100, y: 60, w: 220, h: 120, text: 'Open question: Rate limits for Gemini API?', color: '#FF7D6B', parentId: f.id }, createdBy);
    } else if (template === 'architecture') {
      applyDiagramToDoc(
        doc,
        {
          title: 'MIRRO System Architecture',
          nodes: [
            { id: 'web', label: 'React + Canvas 2D\ny-indexeddb', type: 'rect', color: '#FFE66D' },
            { id: 'ws', label: 'Hocuspocus WS\nAuthoritative Y.Doc', type: 'rect', color: '#C8F135' },
            { id: 'api', label: 'Fastify REST API\nZod + RBAC', type: 'rect', color: '#A9C4FF' },
            { id: 'pg', label: 'PostgreSQL\nUpdates & Snapshots', type: 'ellipse', color: '#7CE8C4' },
            { id: 'worker', label: 'BullMQ Worker\nGemini / Mock AI', type: 'rect', color: '#FFB578' },
          ],
          edges: [
            { from: 'web', to: 'ws', label: 'Yjs sync' },
            { from: 'web', to: 'api', label: 'REST' },
            { from: 'ws', to: 'pg', label: 'persist' },
            { from: 'api', to: 'pg', label: 'drizzle' },
            { from: 'api', to: 'worker', label: 'queue' },
          ],
        },
        { x: -460, y: -220 },
        createdBy
      );
    }
  });
}
