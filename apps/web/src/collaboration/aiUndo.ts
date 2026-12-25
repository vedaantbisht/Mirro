import * as Y from 'yjs';
import type { BoardObject, UpdateBoardObjectInput } from '@mirro/shared';
import { createObject, deleteObject, getObjectsMap, listObjects, updateObject } from '@mirro/board-model';

const AI_UNDO_MARKERS_MAP = 'aiUndoMarkers';
const AI_COMMAND_META = 'aiCommandId';
const AI_COMPENSATION_ORIGIN = 'ai-undo-compensation';

interface UndoStackItemLike {
  meta: Map<unknown, unknown>;
}

const editableFields = [
  'type',
  'x',
  'y',
  'w',
  'h',
  'text',
  'color',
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
] as const satisfies readonly (keyof BoardObject)[];

const nullableFields = new Set<keyof BoardObject>([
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
]);

export interface AiUndoCommand {
  id: string;
  before: BoardObject[];
  after: BoardObject[];
}

function isUnchangedObject(current: BoardObject, expected: BoardObject) {
  return editableFields.every((field) => current[field] === expected[field]);
}

function getConditionalPatch(
  current: BoardObject,
  expected: BoardObject,
  target: BoardObject
): UpdateBoardObjectInput {
  const patch: UpdateBoardObjectInput = {};
  for (const field of editableFields) {
    if (current[field] !== expected[field] || expected[field] === target[field]) continue;
    Object.assign(
      patch,
      target[field] === undefined && nullableFields.has(field)
        ? { [field]: null }
        : { [field]: target[field] }
    );
  }
  return patch;
}

function toCreateInput(object: BoardObject) {
  return {
    id: object.id,
    type: object.type,
    x: object.x,
    y: object.y,
    w: object.w,
    h: object.h,
    text: object.text,
    color: object.color,
    fromId: object.fromId,
    toId: object.toId,
    fromX: object.fromX,
    fromY: object.fromY,
    fromOffsetX: object.fromOffsetX,
    fromOffsetY: object.fromOffsetY,
    toX: object.toX,
    toY: object.toY,
    toOffsetX: object.toOffsetX,
    toOffsetY: object.toOffsetY,
    strokeColor: object.strokeColor,
    fontSize: object.fontSize,
    label: object.label,
    parentId: object.parentId,
    zIndex: object.zIndex,
  };
}

function applyCommand(doc: Y.Doc, command: AiUndoCommand, direction: 'undo' | 'redo') {
  const source = direction === 'undo' ? command.after : command.before;
  const target = direction === 'undo' ? command.before : command.after;
  const sourceById = new Map(source.map((object) => [object.id, object]));
  const targetById = new Map(target.map((object) => [object.id, object]));
  const currentById = new Map(listObjects(doc).map((object) => [object.id, object]));

  doc.transact(() => {
    if (direction === 'redo') {
      for (const object of target) {
        if (sourceById.has(object.id) || currentById.has(object.id)) continue;
        createObject(doc, toCreateInput(object), object.createdBy);
      }
    }

    for (const [id, expected] of sourceById) {
      const desired = targetById.get(id);
      const current = listObjects(doc).find((object) => object.id === id);
      if (!desired || !current) continue;
      const patch = getConditionalPatch(current, expected, desired);
      if (Object.keys(patch).length > 0) updateObject(doc, id, patch);
    }

    if (direction === 'undo') {
      for (const object of [...source].reverse()) {
        if (targetById.has(object.id)) continue;
        const current = listObjects(doc).find((candidate) => candidate.id === object.id);
        const isReferenced = listObjects(doc).some(
          (candidate) =>
            candidate.id !== object.id &&
            (candidate.fromId === object.id ||
              candidate.toId === object.id ||
              candidate.parentId === object.id)
        );
        if (current && !isReferenced && isUnchangedObject(current, object)) deleteObject(doc, object.id);
      }
    }
  }, AI_COMPENSATION_ORIGIN);
}

export function attachAiUndo(
  doc: Y.Doc,
  undoManager: Y.UndoManager,
  trackedOrigins: Set<unknown>
) {
  const commands = new Map<string, AiUndoCommand>();
  const origins = new WeakMap<object, string>();
  const markers = doc.getMap<boolean>(AI_UNDO_MARKERS_MAP);

  const onStackItemAdded = ({
    stackItem,
    origin,
  }: {
    stackItem: UndoStackItemLike;
    origin: unknown;
  }) => {
    const commandId =
      typeof origin === 'object' && origin !== null
        ? origins.get(origin)
        : undefined;
    const currentCommandId =
      origin === undoManager && undoManager.currStackItem?.meta.get(AI_COMMAND_META);
    const id = commandId ?? (typeof currentCommandId === 'string' ? currentCommandId : undefined);
    if (id) stackItem.meta.set(AI_COMMAND_META, id);
  };
  const onStackItemPopped = ({
    stackItem,
    type,
  }: {
    stackItem: UndoStackItemLike;
    type: 'undo' | 'redo';
  }) => {
    const commandId = stackItem.meta.get(AI_COMMAND_META);
    if (typeof commandId !== 'string') return;
    const command = commands.get(commandId);
    if (command) applyCommand(doc, command, type);
  };

  undoManager.on('stack-item-added', onStackItemAdded);
  undoManager.on('stack-item-popped', onStackItemPopped);

  return {
    register(command: AiUndoCommand) {
      if (command.after.length === 0) return;
      commands.set(command.id, command);
      const origin = { kind: 'ai-undo-marker', commandId: command.id };
      origins.set(origin, command.id);
      trackedOrigins.add(origin);
      undoManager.stopCapturing();
      doc.transact(() => markers.set(command.id, true), origin);
      undoManager.stopCapturing();
    },
    destroy() {
      undoManager.off('stack-item-added', onStackItemAdded);
      undoManager.off('stack-item-popped', onStackItemPopped);
      commands.clear();
    },
  };
}
