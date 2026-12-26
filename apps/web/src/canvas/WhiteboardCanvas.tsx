import { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import {
  MousePointer2,
  Hand,
  StickyNote,
  Square,
  Circle,
  Type,
  ArrowUpRight,
  Frame,
  Undo2,
  Redo2,
  Trash2,
  Sparkles,
  MessageSquare,
  ZoomIn,
  ZoomOut,
  Maximize2,
} from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import {
  STICKY_PALETTE,
  type BoardComment,
  type BoardObject,
  type BoardObjectType,
  type CollaboratorPresence,
} from '@mirro/shared';
import { DEFAULT_DIMENSIONS_BY_TYPE } from '@mirro/board-model';
import {
  drawBoardScene,
  fitObjectsInViewport,
  hitTestConnectorHandle,
  hitTestHandle,
  hitTestObject,
  type HandleRect,
  type Viewport,
} from './renderer';

export type CanvasTool = 'select' | 'hand' | BoardObjectType;

interface WhiteboardCanvasProps {
  objects: BoardObject[];
  comments: BoardComment[];
  collaborators: CollaboratorPresence[];
  canEdit: boolean;
  canUndo: boolean;
  canRedo: boolean;
  selectedIds: string[];
  focusObjectId?: string;
  focusObjectIds?: string[];
  onSelectChange: (ids: string[]) => void;
  onAddObject: (input: {
    type: BoardObjectType;
    x: number;
    y: number;
    w: number;
    h: number;
    text: string;
    color?: string;
    fromId?: string;
    toId?: string;
    fromX?: number;
    fromY?: number;
    toX?: number;
    toY?: number;
    label?: string;
    fontSize?: number;
  }) => BoardObject | null;
  onPatchObject: (id: string, patch: Partial<BoardObject>) => void;
  onBatchMove: (moves: Array<{ id: string; x: number; y: number }>) => void;
  onResizeConnectorEndpoint: (id: string, endpoint: 'from' | 'to', x: number, y: number) => void;
  onRemoveObjects: (ids: string[]) => void;
  onUndo: () => void;
  onRedo: () => void;
  onCursorMove: (x: number, y: number) => void;
  onCursorLeave: () => void;
  onOpenAiCluster: () => void;
  onCommentOnObject: (objectId: string) => void;
}

type InteractionState =
  | { kind: 'none' }
  | { kind: 'pan'; startX: number; startY: number; origX: number; origY: number }
  | {
      kind: 'drag';
      startWX: number;
      startWY: number;
      items: Array<{ id: string; origX: number; origY: number }>;
    }
  | {
      kind: 'resize';
      id: string;
      handle: HandleRect['name'];
      startWX: number;
      startWY: number;
      orig: { x: number; y: number; w: number; h: number };
    }
  | { kind: 'resize-connector'; id: string; endpoint: 'from' | 'to' }
  | {
      kind: 'marquee';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      kind: 'connect';
      fromId?: string;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    };

export function WhiteboardCanvas(props: WhiteboardCanvasProps) {
  const {
    objects,
    comments,
    collaborators,
    canEdit,
    canUndo,
    canRedo,
    selectedIds,
    focusObjectId,
    focusObjectIds,
    onSelectChange,
    onAddObject,
    onPatchObject,
    onBatchMove,
    onResizeConnectorEndpoint,
    onRemoveObjects,
    onUndo,
    onRedo,
    onCursorMove,
    onCursorLeave,
    onOpenAiCluster,
    onCommentOnObject,
  } = props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ w: 1200, h: 720 });
  const [viewport, setViewport] = useState<Viewport>({ x: 600, y: 360, zoom: 1 });
  const [tool, setTool] = useState<CanvasTool>(canEdit ? 'select' : 'hand');
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const [draftConnector, setDraftConnector] = useState<{
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } | null>(null);
  const [stickyColor, setStickyColor] = useState<string>('#FFE66D');
  const [showMinimap, setShowMinimap] = useState(true);

  const interactionRef = useRef<InteractionState>({ kind: 'none' });
  const lastCursorSentRef = useRef(0);
  const objectsRef = useRef(objects);
  objectsRef.current = objects;
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const commentCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of comments) {
      if (c.objectId && !c.resolved && !c.parentId) {
        map.set(c.objectId, (map.get(c.objectId) ?? 0) + 1);
      }
    }
    return map;
  }, [comments]);

  // Measure container via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setSize({ w: Math.max(100, rect.width), h: Math.max(100, rect.height) });
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Center initial viewport when objects first arrive
  const centeredOnceRef = useRef(false);
  useEffect(() => {
    if (centeredOnceRef.current) return;
    if (size.w > 120 && objects.length > 0) {
      centeredOnceRef.current = true;
      const minX = Math.min(...objects.map((o) => o.x));
      const maxX = Math.max(...objects.map((o) => o.x + o.w));
      const minY = Math.min(...objects.map((o) => o.y));
      const maxY = Math.max(...objects.map((o) => o.y + o.h));
      const cx = (minX + maxX) / 2;
      const cy = (minY + maxY) / 2;
      const spanW = Math.max(400, maxX - minX + 180);
      const spanH = Math.max(300, maxY - minY + 180);
      const fitZoom = Math.max(0.35, Math.min(1, Math.min(size.w / spanW, size.h / spanH)));
      setViewport({
        x: size.w / 2 - cx * fitZoom,
        y: size.h / 2 - cy * fitZoom,
        zoom: fitZoom,
      });
    } else if (size.w > 120) {
      setViewport({ x: size.w / 2, y: size.h / 2, zoom: 1 });
    }
  }, [objects, size.w, size.h]);

  // Focus specific object when jumped to from search/command palette
  useEffect(() => {
    if (!focusObjectId) return;
    const target = objects.find((o) => o.id === focusObjectId);
    if (!target) return;
    const cx = target.x + target.w / 2;
    const cy = target.y + target.h / 2;
    setViewport((prev) => ({
      ...prev,
      zoom: Math.max(prev.zoom, 0.95),
      x: size.w / 2 - cx * Math.max(prev.zoom, 0.95),
      y: size.h / 2 - cy * Math.max(prev.zoom, 0.95),
    }));
    onSelectChange([target.id]);
  }, [focusObjectId]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusObjectIdsKey = focusObjectIds?.join('\0') ?? '';
  const lastFocusedObjectIdsRef = useRef<{ key: string; width: number; height: number } | null>(null);
  useEffect(() => {
    const lastFocus = lastFocusedObjectIdsRef.current;
    if (
      !focusObjectIds?.length ||
      (lastFocus?.key === focusObjectIdsKey &&
        lastFocus.width === size.w &&
        lastFocus.height === size.h)
    ) {
      return;
    }
    const requestedIds = new Set(focusObjectIds);
    const focusedObjects = objects.filter((object) => requestedIds.has(object.id));
    if (focusedObjects.length !== requestedIds.size) return;

    lastFocusedObjectIdsRef.current = { key: focusObjectIdsKey, width: size.w, height: size.h };
    setViewport(fitObjectsInViewport(focusedObjects, size.w, size.h));
  }, [focusObjectIds, focusObjectIdsKey, objects, size.w, size.h]);

  // Draw canvas on state changes (60fps smooth)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(size.w * dpr);
    canvas.height = Math.round(size.h * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    drawBoardScene(ctx, size.w, size.h, objects, viewport, {
      selectedIds: selectedSet,
      hoveredId,
      editingId,
      marquee,
      draftConnector,
      commentCounts,
    });
  }, [size, objects, viewport, selectedSet, hoveredId, editingId, marquee, draftConnector, commentCounts]);

  const screenToWorld = useCallback((clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { wx: 0, wy: 0 };
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    const vp = viewportRef.current;
    return {
      wx: (sx - vp.x) / vp.zoom,
      wy: (sy - vp.y) / vp.zoom,
    };
  }, []);

  const zoomAt = useCallback((nextZoom: number, screenX: number, screenY: number) => {
    setViewport((prev) => {
      const clamped = Math.max(0.005, Math.min(3.5, nextZoom));
      const wx = (screenX - prev.x) / prev.zoom;
      const wy = (screenY - prev.y) / prev.zoom;
      return {
        zoom: clamped,
        x: screenX - wx * clamped,
        y: screenY - wy * clamped,
      };
    });
  }, []);

  const fitToScreen = useCallback(() => {
    const objs = objectsRef.current;
    setViewport(fitObjectsInViewport(objs, size.w, size.h));
  }, [size.w, size.h]);

  const commitInlineEdit = useCallback(() => {
    if (!editingId) return;
    const obj = objectsRef.current.find((o) => o.id === editingId);
    if (obj && obj.text !== editDraft) {
      onPatchObject(editingId, obj.type === 'frame' ? { text: editDraft, label: editDraft } : { text: editDraft });
    }
    setEditingId(null);
  }, [editingId, editDraft, onPatchObject]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (inInput) {
        if (e.key === 'Escape' && editingId) {
          commitInlineEdit();
        }
        return;
      }

      if (e.code === 'Space') {
        setSpaceHeld(true);
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (canEdit) {
          if (e.shiftKey) onRedo();
          else onUndo();
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        if (canEdit) onRedo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        onSelectChange(objectsRef.current.map((o) => o.id));
        return;
      }

      if ((e.key === 'Delete' || e.key === 'Backspace') && canEdit && selectedIds.length > 0) {
        e.preventDefault();
        onRemoveObjects(selectedIds);
        onSelectChange([]);
        return;
      }

      if (e.key === 'Escape') {
        setTool(canEdit ? 'select' : 'hand');
        onSelectChange([]);
        setEditingId(null);
        return;
      }

      if (!canEdit) return;
      switch (e.key.toLowerCase()) {
        case 'v':
          setTool('select');
          break;
        case 'h':
          setTool('hand');
          break;
        case 'n':
          setTool('sticky');
          break;
        case 'r':
          setTool('rect');
          break;
        case 'o':
          setTool('ellipse');
          break;
        case 't':
          setTool('text');
          break;
        case 'c':
          setTool('connector');
          break;
        case 'f':
          setTool('frame');
          break;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceHeld(false);
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [canEdit, editingId, commitInlineEdit, onRedo, onRemoveObjects, onSelectChange, onUndo, selectedIds]);

  // Wheel zoom/pan
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        zoomAt(viewportRef.current.zoom * factor, e.clientX - rect.left, e.clientY - rect.top);
      } else {
        setViewport((prev) => ({
          ...prev,
          x: prev.x - e.deltaX,
          y: prev.y - e.deltaY,
        }));
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (editingId) commitInlineEdit();
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);

    const { wx, wy } = screenToWorld(e.clientX, e.clientY);

    // Pan with middle mouse, Space+drag, or Hand tool
    if (e.button === 1 || spaceHeld || tool === 'hand' || (!canEdit && e.button === 0)) {
      interactionRef.current = {
        kind: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origX: viewportRef.current.x,
        origY: viewportRef.current.y,
      };
      return;
    }

    // Creation tools
    if (canEdit && tool === 'connector') {
      const hit = hitTestObject(wx, wy, objectsRef.current);
      const fromId = hit && hit.type !== 'connector' && hit.type !== 'frame' ? hit.id : undefined;
      const sx = hit ? hit.x + hit.w / 2 : wx;
      const sy = hit ? hit.y + hit.h / 2 : wy;
      interactionRef.current = { kind: 'connect', fromId, x1: sx, y1: sy, x2: wx, y2: wy };
      setDraftConnector({ x1: sx, y1: sy, x2: wx, y2: wy });
      return;
    }

    if (canEdit && tool !== 'select') {
      const dims = DEFAULT_DIMENSIONS_BY_TYPE[tool];
      const defaultText =
        tool === 'sticky'
          ? ''
          : tool === 'frame'
            ? 'New Frame'
            : tool === 'text'
              ? 'Headline text'
              : tool === 'rect'
                ? 'Step'
                : 'Node';
      const created = onAddObject({
        type: tool,
        x: Math.round(wx - dims.w / 2),
        y: Math.round(wy - dims.h / 2),
        w: dims.w,
        h: dims.h,
        text: defaultText,
        color: tool === 'sticky' ? stickyColor : undefined,
        label: tool === 'frame' ? 'New Frame' : undefined,
        fontSize: tool === 'text' ? 24 : undefined,
      });
      if (created) {
        onSelectChange([created.id]);
        if (tool === 'sticky' || tool === 'text') {
          setEditingId(created.id);
          setEditDraft(created.text);
        }
      }
      setTool('select');
      return;
    }

    // Select mode: check resize handles on currently selected single object
    if (canEdit && selectedIds.length === 1) {
      const selObj = objectsRef.current.find((o) => o.id === selectedIds[0]);
      if (selObj) {
        if (selObj.type === 'connector') {
          const endpoint = hitTestConnectorHandle(
            wx,
            wy,
            selObj,
            objectsRef.current,
            viewportRef.current.zoom
          );
          if (endpoint) {
            interactionRef.current = { kind: 'resize-connector', id: selObj.id, endpoint };
            return;
          }
        } else {
          const handle = hitTestHandle(wx, wy, selObj, viewportRef.current.zoom);
          if (handle) {
            interactionRef.current = {
              kind: 'resize',
              id: selObj.id,
              handle,
              startWX: wx,
              startWY: wy,
              orig: { x: selObj.x, y: selObj.y, w: selObj.w, h: selObj.h },
            };
            return;
          }
        }
      }
    }

    const hit = hitTestObject(wx, wy, objectsRef.current);
    if (hit) {
      let nextSelected = selectedIds;
      if (e.shiftKey) {
        if (selectedSet.has(hit.id)) {
          nextSelected = selectedIds.filter((id) => id !== hit.id);
        } else {
          nextSelected = [...selectedIds, hit.id];
        }
      } else if (!selectedSet.has(hit.id)) {
        nextSelected = [hit.id];
      }
      onSelectChange(nextSelected);

      if (canEdit) {
        const items = nextSelected
          .map((id) => objectsRef.current.find((o) => o.id === id))
          .filter((o): o is BoardObject => Boolean(o))
          .map((o) => ({ id: o.id, origX: o.x, origY: o.y }));
        interactionRef.current = { kind: 'drag', startWX: wx, startWY: wy, items };
      }
      return;
    }

    // Empty canvas click -> start marquee
    if (!e.shiftKey) onSelectChange([]);
    interactionRef.current = { kind: 'marquee', x1: wx, y1: wy, x2: wx, y2: wy };
    setMarquee({ x1: wx, y1: wy, x2: wx, y2: wy });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { wx, wy } = screenToWorld(e.clientX, e.clientY);

    // Throttle live cursor broadcast to ~25Hz
    const now = performance.now();
    if (now - lastCursorSentRef.current > 40) {
      lastCursorSentRef.current = now;
      onCursorMove(Math.round(wx), Math.round(wy));
    }

    const state = interactionRef.current;
    if (state.kind === 'pan') {
      setViewport((prev) => ({
        ...prev,
        x: state.origX + (e.clientX - state.startX),
        y: state.origY + (e.clientY - state.startY),
      }));
      return;
    }

    if (state.kind === 'drag') {
      const dx = wx - state.startWX;
      const dy = wy - state.startWY;
      onBatchMove(
        state.items.map((item) => ({
          id: item.id,
          x: Math.round(item.origX + dx),
          y: Math.round(item.origY + dy),
        }))
      );
      return;
    }

    if (state.kind === 'resize') {
      const dx = wx - state.startWX;
      const dy = wy - state.startWY;
      let { x, y, w, h } = state.orig;
      const MIN = 40;
      if (state.handle.includes('e')) w = Math.max(MIN, w + dx);
      if (state.handle.includes('s')) h = Math.max(MIN, h + dy);
      if (state.handle.includes('w')) {
        const nextW = Math.max(MIN, w - dx);
        x = x + (w - nextW);
        w = nextW;
      }
      if (state.handle.includes('n')) {
        const nextH = Math.max(MIN, h - dy);
        y = y + (h - nextH);
        h = nextH;
      }
      onPatchObject(state.id, {
        x: Math.round(x),
        y: Math.round(y),
        w: Math.round(w),
        h: Math.round(h),
      });
      return;
    }

    if (state.kind === 'resize-connector') {
      onResizeConnectorEndpoint(state.id, state.endpoint, Math.round(wx), Math.round(wy));
      return;
    }

    if (state.kind === 'marquee') {
      state.x2 = wx;
      state.y2 = wy;
      setMarquee({ x1: state.x1, y1: state.y1, x2: wx, y2: wy });
      return;
    }

    if (state.kind === 'connect') {
      state.x2 = wx;
      state.y2 = wy;
      setDraftConnector({ x1: state.x1, y1: state.y1, x2: wx, y2: wy });
      return;
    }

    // Idle hover detection
    const hit = hitTestObject(wx, wy, objectsRef.current);
    setHoveredId(hit ? hit.id : null);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const state = interactionRef.current;
    if (state.kind === 'marquee') {
      const minX = Math.min(state.x1, state.x2);
      const maxX = Math.max(state.x1, state.x2);
      const minY = Math.min(state.y1, state.y2);
      const maxY = Math.max(state.y1, state.y2);
      if (maxX - minX > 6 || maxY - minY > 6) {
        const hits = objectsRef.current
          .filter(
            (o) =>
              o.type !== 'frame' &&
              o.x + o.w >= minX &&
              o.x <= maxX &&
              o.y + o.h >= minY &&
              o.y <= maxY
          )
          .map((o) => o.id);
        onSelectChange(hits);
      }
      setMarquee(null);
    } else if (state.kind === 'connect') {
      const { wx, wy } = screenToWorld(e.clientX, e.clientY);
      const hit = hitTestObject(wx, wy, objectsRef.current);
      const toId =
        hit && hit.type !== 'connector' && hit.type !== 'frame' && hit.id !== state.fromId
          ? hit.id
          : undefined;
      if (Math.hypot(wx - state.x1, wy - state.y1) > 16 || toId) {
        const created = onAddObject({
          type: 'connector',
          x: Math.round(Math.min(state.x1, wx)),
          y: Math.round(Math.min(state.y1, wy)),
          w: Math.max(20, Math.round(Math.abs(wx - state.x1))),
          h: Math.max(20, Math.round(Math.abs(wy - state.y1))),
          fromId: state.fromId,
          toId,
          fromX: Math.round(state.x1),
          fromY: Math.round(state.y1),
          toX: Math.round(wx),
          toY: Math.round(wy),
          text: '',
          color: '#171614',
        });
        if (created) onSelectChange([created.id]);
      }
      setDraftConnector(null);
      setTool('select');
    }
    interactionRef.current = { kind: 'none' };
  };

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canEdit) return;
    const { wx, wy } = screenToWorld(e.clientX, e.clientY);
    const hit = hitTestObject(wx, wy, objectsRef.current);
    if (hit && hit.type !== 'connector') {
      setEditingId(hit.id);
      setEditDraft(hit.type === 'frame' ? hit.label || hit.text : hit.text);
      onSelectChange([hit.id]);
    } else if (!hit) {
      // Double-click empty canvas -> drop a sticky note immediately
      const created = onAddObject({
        type: 'sticky',
        x: Math.round(wx - 110),
        y: Math.round(wy - 85),
        w: 220,
        h: 170,
        text: '',
        color: stickyColor,
      });
      if (created) {
        onSelectChange([created.id]);
        setEditingId(created.id);
        setEditDraft('');
      }
    }
  };

  const editingObject = editingId ? objects.find((o) => o.id === editingId) : null;
  const selectedObjects = selectedIds
    .map((id) => objects.find((o) => o.id === id))
    .filter((o): o is BoardObject => Boolean(o));

  const tools: Array<{ id: CanvasTool; label: string; icon: typeof MousePointer2; shortcut: string; editOnly?: boolean }> = [
    { id: 'select', label: 'Select', icon: MousePointer2, shortcut: 'V' },
    { id: 'hand', label: 'Pan', icon: Hand, shortcut: 'H' },
    { id: 'sticky', label: 'Sticky', icon: StickyNote, shortcut: 'N', editOnly: true },
    { id: 'rect', label: 'Rect', icon: Square, shortcut: 'R', editOnly: true },
    { id: 'ellipse', label: 'Ellipse', icon: Circle, shortcut: 'O', editOnly: true },
    { id: 'text', label: 'Text', icon: Type, shortcut: 'T', editOnly: true },
    { id: 'connector', label: 'Arrow', icon: ArrowUpRight, shortcut: 'C', editOnly: true },
    { id: 'frame', label: 'Frame', icon: Frame, shortcut: 'F', editOnly: true },
  ];

  // Mini-map bounding box calculation
  const minimapBounds = useMemo(() => {
    if (objects.length === 0) return { minX: -500, minY: -350, maxX: 500, maxY: 350 };
    const minX = Math.min(-300, ...objects.map((o) => o.x)) - 120;
    const minY = Math.min(-200, ...objects.map((o) => o.y)) - 120;
    const maxX = Math.max(300, ...objects.map((o) => o.x + o.w)) + 120;
    const maxY = Math.max(200, ...objects.map((o) => o.y + o.h)) + 120;
    return { minX, minY, maxX, maxY };
  }, [objects]);

  const cursorClass =
    spaceHeld || tool === 'hand'
      ? 'cursor-grab active:cursor-grabbing'
      : tool === 'select'
        ? hoveredId
          ? 'cursor-move'
          : 'cursor-default'
        : 'cursor-crosshair';

  return (
    <div ref={containerRef} className="relative h-full w-full overflow-hidden select-none bg-[#F5F0E6]">
      <canvas
        ref={canvasRef}
        className={`block h-full w-full touch-none ${cursorClass}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={onCursorLeave}
        onDoubleClick={handleDoubleClick}
      />

      {/* Live collaborator cursors */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden">
        {collaborators.map((col) => {
          if (!col.cursor) return null;
          const sx = col.cursor.x * viewport.zoom + viewport.x;
          const sy = col.cursor.y * viewport.zoom + viewport.y;
          if (sx < -40 || sy < -40 || sx > size.w + 40 || sy > size.h + 40) return null;
          return (
            <motion.div
              key={col.clientId}
              animate={{ x: sx, y: sy }}
              transition={{ type: 'spring', damping: 28, stiffness: 320, mass: 0.4 }}
              className="absolute top-0 left-0 z-20"
            >
              <svg width="20" height="22" viewBox="0 0 20 22" fill="none" className="-translate-x-[2px] -translate-y-[2px] drop-shadow">
                <path
                  d="M2 2L17 9.5L9.8 11.7L7 19L2 2Z"
                  fill={col.color}
                  stroke="#FCF9F3"
                  strokeWidth="1.6"
                  strokeLinejoin="round"
                />
              </svg>
              <span
                className="ml-3 -mt-1 inline-block rounded-full border border-[#FCF9F3] px-2 py-0.5 text-[10px] font-bold text-[#FCF9F3] shadow"
                style={{ backgroundColor: col.color }}
              >
                {col.name}
              </span>
            </motion.div>
          );
        })}
      </div>

      {/* Inline text editor overlay */}
      {editingObject && editingObject.type !== 'connector' && (
        <textarea
          autoFocus
          value={editDraft}
          onChange={(e) => setEditDraft(e.target.value)}
          onBlur={commitInlineEdit}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              commitInlineEdit();
            }
          }}
          style={{
            left: editingObject.x * viewport.zoom + viewport.x,
            top: editingObject.y * viewport.zoom + viewport.y,
            width: Math.max(120, editingObject.w * viewport.zoom),
            height:
              editingObject.type === 'frame'
                ? Math.max(36, 36 * viewport.zoom)
                : Math.max(54, editingObject.h * viewport.zoom),
            backgroundColor:
              editingObject.type === 'text'
                ? 'rgba(252,249,243,0.92)'
                : editingObject.type === 'frame'
                  ? '#171614'
                  : editingObject.color || '#FFE66D',
            color: editingObject.type === 'frame' ? '#FCF9F3' : '#171614',
            fontSize: `${Math.max(12, (editingObject.fontSize ?? (editingObject.type === 'text' ? 22 : 15)) * viewport.zoom)}px`,
          }}
          className="absolute z-30 resize-none rounded-lg border-2 border-[#2557FF] p-3 font-semibold leading-snug shadow-xl outline-none"
        />
      )}

      {/* Contextual floating toolbar when objects are selected */}
      <AnimatePresence>
        {canEdit && selectedObjects.length > 0 && !editingId && (
          <motion.div
            initial={{ opacity: 0, y: 10, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.96 }}
            transition={{ duration: 0.16 }}
            className="studio-panel absolute top-20 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-full px-3 py-1.5"
          >
            <span className="font-mono-tech px-2 text-[11px] font-semibold text-[#59554C]">
              {selectedObjects.length} selected
            </span>
            <div className="h-5 w-px bg-[#171614]/15" />
            <div className="flex items-center gap-1">
              {STICKY_PALETTE.slice(0, 6).map((swatch) => (
                <button
                  key={swatch.hex}
                  title={swatch.name}
                  onClick={() => {
                    setStickyColor(swatch.hex);
                    selectedObjects.forEach((o) => onPatchObject(o.id, { color: swatch.hex }));
                  }}
                  className="h-5 w-5 rounded-full border border-[#171614]/30 transition hover:scale-110"
                  style={{ backgroundColor: swatch.hex }}
                />
              ))}
            </div>
            <div className="h-5 w-px bg-[#171614]/15" />
            {selectedObjects.length >= 2 && (
              <button
                onClick={onOpenAiCluster}
                className="flex items-center gap-1.5 rounded-full border border-[#171614] bg-[#C8F135] px-2.5 py-1 text-xs font-bold text-[#171614] transition hover:brightness-95"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Cluster
              </button>
            )}
            {selectedObjects.length === 1 && (
              <button
                onClick={() => onCommentOnObject(selectedObjects[0].id)}
                className="flex items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold text-[#171614] hover:bg-[#171614]/8"
                title="Comment on object"
              >
                <MessageSquare className="h-3.5 w-3.5" />
                Comment
              </button>
            )}
            <button
              onClick={() => {
                onRemoveObjects(selectedIds);
                onSelectChange([]);
              }}
              className="rounded-full p-1.5 text-[#FF5D47] hover:bg-[#FF5D47]/12"
              title="Delete (Del)"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Bottom Floating Studio Toolbar */}
      <motion.div
        initial={{ y: 20, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        className="studio-panel absolute bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-2xl p-1.5"
      >
        {tools
          .filter((t) => canEdit || !t.editOnly)
          .map((t) => {
            const Icon = t.icon;
            const active = tool === t.id;
            return (
              <button
                key={t.id}
                title={`${t.label} (${t.shortcut})`}
                onClick={() => setTool(t.id)}
                className={`group relative flex h-10 w-10 items-center justify-center rounded-xl transition ${
                  active
                    ? 'bg-[#171614] text-[#C8F135] shadow-[2px_2px_0_#C8F135]'
                    : 'text-[#171614] hover:bg-[#171614]/8'
                }`}
              >
                <Icon className="h-[18px] w-[18px]" />
              </button>
            );
          })}

        {canEdit && (
          <>
            <div className="mx-1 h-6 w-px bg-[#171614]/15" />
            <button
              title="Undo (Ctrl+Z)"
              disabled={!canUndo}
              onClick={onUndo}
              className="flex h-10 w-10 items-center justify-center rounded-xl text-[#171614] transition hover:bg-[#171614]/8 disabled:opacity-30"
            >
              <Undo2 className="h-4 w-4" />
            </button>
            <button
              title="Redo (Ctrl+Shift+Z)"
              disabled={!canRedo}
              onClick={onRedo}
              className="flex h-10 w-10 items-center justify-center rounded-xl text-[#171614] transition hover:bg-[#171614]/8 disabled:opacity-30"
            >
              <Redo2 className="h-4 w-4" />
            </button>
          </>
        )}
      </motion.div>

      {/* Bottom-left Zoom Controls */}
      <div className="studio-panel absolute bottom-5 left-5 z-30 flex items-center gap-1 rounded-xl p-1">
        <button
          onClick={() => zoomAt(viewport.zoom * 0.85, size.w / 2, size.h / 2)}
          className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-[#171614]/8"
          title="Zoom out"
        >
          <ZoomOut className="h-4 w-4" />
        </button>
        <button
          onClick={fitToScreen}
          className="font-mono-tech min-w-[52px] rounded-lg px-2 py-1 text-center text-[11px] font-semibold hover:bg-[#171614]/8"
          title="Fit all objects"
        >
          {Math.round(viewport.zoom * 100)}%
        </button>
        <button
          onClick={() => zoomAt(viewport.zoom * 1.15, size.w / 2, size.h / 2)}
          className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-[#171614]/8"
          title="Zoom in"
        >
          <ZoomIn className="h-4 w-4" />
        </button>
        <button
          onClick={fitToScreen}
          className="flex h-8 w-8 items-center justify-center rounded-lg hover:bg-[#171614]/8"
          title="Fit to screen"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Bottom-right Mini-map */}
      {showMinimap && (
        <div className="studio-panel absolute right-5 bottom-5 z-30 hidden overflow-hidden rounded-xl p-2 md:block">
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="font-mono-tech text-[9px] font-semibold tracking-wider text-[#59554C] uppercase">
              Map · {objects.length}
            </span>
            <button
              onClick={() => setShowMinimap(false)}
              className="text-[10px] font-bold text-[#59554C] hover:text-[#171614]"
            >
              ×
            </button>
          </div>
          <svg
            width="156"
            height="96"
            viewBox={`${minimapBounds.minX} ${minimapBounds.minY} ${minimapBounds.maxX - minimapBounds.minX} ${minimapBounds.maxY - minimapBounds.minY}`}
            className="rounded-lg bg-[#EFE9DD]"
          >
            {objects.map((o) =>
              o.type === 'connector' ? null : (
                <rect
                  key={o.id}
                  x={o.x}
                  y={o.y}
                  width={Math.max(12, o.w)}
                  height={Math.max(12, o.h)}
                  rx={o.type === 'ellipse' ? 24 : 4}
                  fill={o.type === 'frame' ? 'rgba(23,22,20,0.08)' : o.color || '#FFE66D'}
                  stroke="rgba(23,22,20,0.22)"
                  strokeWidth={o.type === 'frame' ? 6 : 3}
                />
              )
            )}
            <rect
              x={-viewport.x / viewport.zoom}
              y={-viewport.y / viewport.zoom}
              width={size.w / viewport.zoom}
              height={size.h / viewport.zoom}
              fill="rgba(37,87,255,0.08)"
              stroke="#2557FF"
              strokeWidth={Math.max(8, (minimapBounds.maxX - minimapBounds.minX) * 0.008)}
            />
          </svg>
        </div>
      )}
    </div>
  );
}
