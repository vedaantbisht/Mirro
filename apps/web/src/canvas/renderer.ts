import type { BoardObject } from '@mirro/shared';
import { getConnectorEndpoints } from '@mirro/board-model';

export interface Viewport {
  x: number; // world offset x (top-left of screen in world coords? We use screen = (world - cam) * zoom)
  y: number;
  zoom: number;
}

export function fitObjectsInViewport(
  objects: BoardObject[],
  width: number,
  height: number
): Viewport {
  if (objects.length === 0) return { x: width / 2, y: height / 2, zoom: 1 };

  const minX = Math.min(...objects.map((obj) => obj.x));
  const maxX = Math.max(...objects.map((obj) => obj.x + obj.w));
  const minY = Math.min(...objects.map((obj) => obj.y));
  const maxY = Math.max(...objects.map((obj) => obj.y + obj.h));
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const spanW = Math.max(360, maxX - minX + 180);
  const spanH = Math.max(260, maxY - minY + 180);
  const zoom = Math.max(0.005, Math.min(1.5, width / spanW, height / spanH));

  return {
    x: width / 2 - cx * zoom,
    y: height / 2 - cy * zoom,
    zoom,
  };
}

export interface HandleRect {
  name: 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
  x: number;
  y: number;
}

export interface ConnectorHandle {
  endpoint: 'from' | 'to';
  x: number;
  y: number;
}

export function getResizeHandles(obj: BoardObject): HandleRect[] {
  const { x, y, w, h } = obj;
  return [
    { name: 'nw', x, y },
    { name: 'n', x: x + w / 2, y },
    { name: 'ne', x: x + w, y },
    { name: 'e', x: x + w, y: y + h / 2 },
    { name: 'se', x: x + w, y: y + h },
    { name: 's', x: x + w / 2, y: y + h },
    { name: 'sw', x, y: y + h },
    { name: 'w', x, y: y + h / 2 },
  ];
}

export function getConnectorHandles(
  obj: BoardObject,
  objects: BoardObject[]
): ConnectorHandle[] {
  const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, new Map(objects.map((item) => [item.id, item])));
  return [
    { endpoint: 'from', x: x1, y: y1 },
    { endpoint: 'to', x: x2, y: y2 },
  ];
}

export function hitTestConnectorHandle(
  worldX: number,
  worldY: number,
  obj: BoardObject,
  objects: BoardObject[],
  zoom: number
): ConnectorHandle['endpoint'] | null {
  const tol = 10 / zoom;
  for (const handle of getConnectorHandles(obj, objects)) {
    if (Math.abs(worldX - handle.x) <= tol && Math.abs(worldY - handle.y) <= tol) {
      return handle.endpoint;
    }
  }
  return null;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string[] {
  if (!text) return [];
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (const para of paragraphs) {
    if (para.length === 0) {
      lines.push('');
      continue;
    }
    const words = para.split(' ');
    let current = '';
    for (const word of words) {
      const test = current ? `${current} ${word}` : word;
      if (ctx.measureText(test).width > maxWidth && current) {
        lines.push(current);
        current = word;
      } else {
        current = test;
      }
    }
    if (current) lines.push(current);
  }
  return lines;
}

function drawTextInBox(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  w: number,
  h: number,
  opts: {
    fontSize?: number;
    color?: string;
    align?: CanvasTextAlign;
    valign?: 'top' | 'middle';
    fontWeight?: string;
    fontFamily?: string;
    padding?: number;
  } = {}
) {
  if (!text) return;
  const pad = opts.padding ?? 14;
  const fontSize = opts.fontSize ?? 15;
  const lineHeight = fontSize * 1.38;
  ctx.save();
  ctx.font = `${opts.fontWeight ?? '500'} ${fontSize}px ${
    opts.fontFamily ?? '"Plus Jakarta Sans", sans-serif'
  }`;
  ctx.fillStyle = opts.color ?? '#171614';
  ctx.textAlign = opts.align ?? 'left';
  ctx.textBaseline = 'top';

  const maxWidth = Math.max(20, w - pad * 2);
  const lines = wrapTextLines(ctx, text, maxWidth);
  const totalH = lines.length * lineHeight;

  let startY = y + pad;
  if (opts.valign === 'middle') {
    startY = y + Math.max(pad / 2, (h - totalH) / 2);
  }

  const drawX = opts.align === 'center' ? x + w / 2 : x + pad;
  const maxLines = Math.max(1, Math.floor((h - pad) / lineHeight));
  const clipped = lines.slice(0, maxLines);

  clipped.forEach((line, idx) => {
    let display = line;
    if (idx === maxLines - 1 && lines.length > maxLines) {
      display = `${line.slice(0, Math.max(0, line.length - 2))}…`;
    }
    ctx.fillText(display, drawX, startY + idx * lineHeight);
  });
  ctx.restore();
}

export function drawBoardScene(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  objects: BoardObject[],
  viewport: Viewport,
  options: {
    selectedIds: Set<string>;
    hoveredId: string | null;
    editingId: string | null;
    marquee: { x1: number; y1: number; x2: number; y2: number } | null;
    draftConnector: { x1: number; y1: number; x2: number; y2: number } | null;
    commentCounts: Map<string, number>;
    darkGrid?: boolean;
  }
) {
  ctx.save();

  // Background — warm studio cream
  ctx.fillStyle = '#F5F0E6';
  ctx.fillRect(0, 0, width, height);

  // Adaptive dot grid in world space
  const baseStep = viewport.zoom < 0.35 ? 160 : viewport.zoom < 0.7 ? 80 : 40;
  const worldLeft = -viewport.x / viewport.zoom;
  const worldTop = -viewport.y / viewport.zoom;
  const worldRight = (width - viewport.x) / viewport.zoom;
  const worldBottom = (height - viewport.y) / viewport.zoom;

  const startX = Math.floor(worldLeft / baseStep) * baseStep;
  const startY = Math.floor(worldTop / baseStep) * baseStep;

  ctx.fillStyle = 'rgba(23, 22, 20, 0.14)';
  const dotRadius = Math.max(0.9, Math.min(2, 1.35 * Math.sqrt(viewport.zoom)));
  for (let gx = startX; gx <= worldRight + baseStep; gx += baseStep) {
    const sx = gx * viewport.zoom + viewport.x;
    for (let gy = startY; gy <= worldBottom + baseStep; gy += baseStep) {
      const sy = gy * viewport.zoom + viewport.y;
      ctx.beginPath();
      ctx.arc(sx, sy, dotRadius, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Transform into world coordinates
  ctx.translate(viewport.x, viewport.y);
  ctx.scale(viewport.zoom, viewport.zoom);

  const byId = new Map<string, BoardObject>();
  for (const o of objects) byId.set(o.id, o);

  // Cull buffer for smooth panning
  const pad = 160;
  const minX = worldLeft - pad;
  const minY = worldTop - pad;
  const maxX = worldRight + pad;
  const maxY = worldBottom + pad;

  // Draw order: frames -> connectors -> shapes/stickies/text
  const frames: BoardObject[] = [];
  const connectors: BoardObject[] = [];
  const foreground: BoardObject[] = [];

  for (const obj of objects) {
    if (obj.type === 'frame') frames.push(obj);
    else if (obj.type === 'connector') connectors.push(obj);
    else foreground.push(obj);
  }

  // 1. Frames
  for (const f of frames) {
    if (f.x + f.w < minX || f.x > maxX || f.y + f.h < minY || f.y > maxY) continue;
    ctx.save();
    drawRoundedRect(ctx, f.x, f.y, f.w, f.h, 16);
    ctx.fillStyle = f.color || 'rgba(239, 233, 221, 0.72)';
    ctx.globalAlpha = 0.78;
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([7, 5]);
    ctx.strokeStyle = 'rgba(23, 22, 20, 0.28)';
    ctx.stroke();
    ctx.setLineDash([]);

    // Editorial frame header pill
    const label = f.label || f.text || 'Frame';
    ctx.font = '600 12px "JetBrains Mono", monospace';
    const tw = ctx.measureText(label.toUpperCase()).width;
    drawRoundedRect(ctx, f.x + 12, f.y - 13, Math.min(f.w - 24, tw + 24), 24, 999);
    ctx.fillStyle = '#171614';
    ctx.fill();
    ctx.fillStyle = '#FCF9F3';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(label.toUpperCase(), f.x + 24, f.y - 1);
    ctx.restore();
  }

  // 2. Connectors
  for (const c of connectors) {
    const { x1, y1, x2, y2 } = getConnectorEndpoints(c, byId);
    const cMinX = Math.min(x1, x2) - 40;
    const cMaxX = Math.max(x1, x2) + 40;
    const cMinY = Math.min(y1, y2) - 40;
    const cMaxY = Math.max(y1, y2) + 40;
    if (cMaxX < minX || cMinX > maxX || cMaxY < minY || cMinY > maxY) continue;

    ctx.save();
    const isSel = options.selectedIds.has(c.id);
    ctx.strokeStyle = isSel ? '#2557FF' : c.strokeColor || c.color || '#171614';
    ctx.lineWidth = isSel ? 3 : 2.2;
    ctx.lineCap = 'round';

    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    const ctrlOffset = Math.min(90, dist * 0.35);
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const cx1 = horizontal ? x1 + Math.sign(dx || 1) * ctrlOffset : x1;
    const cy1 = horizontal ? y1 : y1 + Math.sign(dy || 1) * ctrlOffset;
    const cx2 = horizontal ? x2 - Math.sign(dx || 1) * ctrlOffset : x2;
    const cy2 = horizontal ? y2 : y2 - Math.sign(dy || 1) * ctrlOffset;

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.bezierCurveTo(cx1, cy1, cx2, cy2, x2, y2);
    ctx.stroke();

    // Arrowhead tangent at end
    const angle = Math.atan2(y2 - cy2, x2 - cx2);
    const headLen = 11;
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fillStyle = ctx.strokeStyle;
    ctx.fill();

    // Optional label pill at Bezier midpoint (t=0.5)
    if (c.text && options.editingId !== c.id) {
      const mx = 0.125 * x1 + 0.375 * cx1 + 0.375 * cx2 + 0.125 * x2;
      const my = 0.125 * y1 + 0.375 * cy1 + 0.375 * cy2 + 0.125 * y2;
      ctx.font = '600 11px "JetBrains Mono", monospace';
      const lw = ctx.measureText(c.text).width + 14;
      drawRoundedRect(ctx, mx - lw / 2, my - 10, lw, 20, 999);
      ctx.fillStyle = '#FCF9F3';
      ctx.fill();
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(23, 22, 20, 0.25)';
      ctx.stroke();
      ctx.fillStyle = '#171614';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.text, mx, my);
    }

    ctx.restore();
  }

  // 3. Stickies, shapes, text
  for (const obj of foreground) {
    if (obj.x + obj.w < minX || obj.x > maxX || obj.y + obj.h < minY || obj.y > maxY) continue;
    const isEditing = options.editingId === obj.id;
    const isHovered = options.hoveredId === obj.id;

    ctx.save();

    if (obj.type === 'sticky') {
      // Layered physical shadow
      ctx.shadowColor = 'rgba(23, 22, 20, 0.18)';
      ctx.shadowBlur = 18;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 9;
      drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 8);
      ctx.fillStyle = obj.color || '#FFE66D';
      ctx.fill();

      // Clear shadow for crisp details
      ctx.shadowColor = 'transparent';
      ctx.lineWidth = 1.2;
      ctx.strokeStyle = 'rgba(23, 22, 20, 0.14)';
      ctx.stroke();

      // Top tape strip accent
      drawRoundedRect(ctx, obj.x + obj.w / 2 - 26, obj.y - 6, 52, 13, 3);
      ctx.fillStyle = 'rgba(252, 249, 243, 0.72)';
      ctx.fill();
      ctx.lineWidth = 0.8;
      ctx.strokeStyle = 'rgba(23, 22, 20, 0.08)';
      ctx.stroke();

      // Subtle bottom fold sheen
      ctx.beginPath();
      ctx.moveTo(obj.x + obj.w - 18, obj.y + obj.h);
      ctx.lineTo(obj.x + obj.w, obj.y + obj.h - 18);
      ctx.lineTo(obj.x + obj.w, obj.y + obj.h);
      ctx.closePath();
      ctx.fillStyle = 'rgba(23, 22, 20, 0.08)';
      ctx.fill();

      if (!isEditing) {
        drawTextInBox(ctx, obj.text, obj.x, obj.y + 8, obj.w, obj.h - 12, {
          fontSize: obj.fontSize ?? 15,
          fontWeight: '600',
          color: '#171614',
          padding: 18,
          valign: 'top',
        });
      }
    } else if (obj.type === 'rect') {
      // Crisp hard editorial offset shadow
      drawRoundedRect(ctx, obj.x + 4, obj.y + 4, obj.w, obj.h, 12);
      ctx.fillStyle = 'rgba(23, 22, 20, 0.1)';
      ctx.fill();

      drawRoundedRect(ctx, obj.x, obj.y, obj.w, obj.h, 12);
      ctx.fillStyle = obj.color || '#FCF9F3';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = obj.strokeColor || '#171614';
      ctx.stroke();

      if (!isEditing) {
        drawTextInBox(ctx, obj.text, obj.x, obj.y, obj.w, obj.h, {
          fontSize: obj.fontSize ?? 15,
          fontWeight: '600',
          align: 'center',
          valign: 'middle',
          padding: 14,
        });
      }
    } else if (obj.type === 'ellipse') {
      const cx = obj.x + obj.w / 2;
      const cy = obj.y + obj.h / 2;
      ctx.beginPath();
      ctx.ellipse(cx + 3, cy + 4, obj.w / 2, obj.h / 2, 0, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(23, 22, 20, 0.1)';
      ctx.fill();

      ctx.beginPath();
      ctx.ellipse(cx, cy, obj.w / 2, obj.h / 2, 0, 0, Math.PI * 2);
      ctx.fillStyle = obj.color || '#A9C4FF';
      ctx.fill();
      ctx.lineWidth = 1.8;
      ctx.strokeStyle = obj.strokeColor || '#171614';
      ctx.stroke();

      if (!isEditing) {
        drawTextInBox(ctx, obj.text, obj.x + 12, obj.y + 8, obj.w - 24, obj.h - 16, {
          fontSize: obj.fontSize ?? 14,
          fontWeight: '600',
          align: 'center',
          valign: 'middle',
          padding: 8,
        });
      }
    } else if (obj.type === 'text') {
      if (isHovered && !options.selectedIds.has(obj.id)) {
        ctx.strokeStyle = 'rgba(37, 87, 255, 0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.strokeRect(obj.x - 4, obj.y - 4, obj.w + 8, obj.h + 8);
        ctx.setLineDash([]);
      }
      if (!isEditing) {
        drawTextInBox(ctx, obj.text || 'Double-click to edit', obj.x, obj.y, obj.w, obj.h, {
          fontSize: obj.fontSize ?? 22,
          fontWeight: '700',
          color: obj.text ? obj.color || '#171614' : 'rgba(23,22,20,0.35)',
          fontFamily: '"Fraunces", Georgia, serif',
          padding: 4,
          valign: 'top',
        });
      }
    }

    // Comment badge indicator
    const cCount = options.commentCounts.get(obj.id) ?? 0;
    if (cCount > 0) {
      const bx = obj.x + obj.w - 6;
      const by = obj.y - 6;
      ctx.beginPath();
      ctx.arc(bx, by, 12, 0, Math.PI * 2);
      ctx.fillStyle = '#FF5D47';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#FCF9F3';
      ctx.stroke();
      ctx.fillStyle = '#FCF9F3';
      ctx.font = '700 10px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(cCount), bx, by + 0.5);
    }

    ctx.restore();
  }

  // Hover highlight
  if (options.hoveredId && !options.selectedIds.has(options.hoveredId)) {
    const hovered = byId.get(options.hoveredId);
    if (hovered && hovered.type !== 'connector') {
      ctx.save();
      ctx.strokeStyle = 'rgba(37, 87, 255, 0.45)';
      ctx.lineWidth = 1.6 / viewport.zoom;
      ctx.strokeRect(hovered.x - 2, hovered.y - 2, hovered.w + 4, hovered.h + 4);
      ctx.restore();
    }
  }

  // Selection outline + 8-point resize handles
  const selectedObjects = Array.from(options.selectedIds)
    .map((id) => byId.get(id))
    .filter((o): o is BoardObject => Boolean(o));

  if (selectedObjects.length > 0) {
    ctx.save();
    for (const sel of selectedObjects) {
      if (sel.type === 'connector') continue;
      ctx.strokeStyle = '#2557FF';
      ctx.lineWidth = 2 / viewport.zoom;
      ctx.strokeRect(sel.x - 3, sel.y - 3, sel.w + 6, sel.h + 6);
    }

    if (selectedObjects.length === 1 && selectedObjects[0].type === 'connector') {
      for (const handle of getConnectorHandles(selectedObjects[0], objects)) {
        ctx.beginPath();
        ctx.arc(handle.x, handle.y, 6 / viewport.zoom, 0, Math.PI * 2);
        ctx.fillStyle = '#FCF9F3';
        ctx.fill();
        ctx.lineWidth = 2 / viewport.zoom;
        ctx.strokeStyle = '#2557FF';
        ctx.stroke();
      }
    } else if (selectedObjects.length === 1) {
      const handles = getResizeHandles(selectedObjects[0]);
      const hs = 8 / viewport.zoom;
      for (const h of handles) {
        ctx.fillStyle = '#FCF9F3';
        ctx.strokeStyle = '#2557FF';
        ctx.lineWidth = 2 / viewport.zoom;
        ctx.fillRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
        ctx.strokeRect(h.x - hs / 2, h.y - hs / 2, hs, hs);
      }
    }
    ctx.restore();
  }

  // Draft connector preview
  if (options.draftConnector) {
    const { x1, y1, x2, y2 } = options.draftConnector;
    ctx.save();
    ctx.strokeStyle = '#2557FF';
    ctx.lineWidth = 2.4;
    ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#2557FF';
    ctx.beginPath();
    ctx.arc(x2, y2, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Marquee selection box
  if (options.marquee) {
    const mx = Math.min(options.marquee.x1, options.marquee.x2);
    const my = Math.min(options.marquee.y1, options.marquee.y2);
    const mw = Math.abs(options.marquee.x2 - options.marquee.x1);
    const mh = Math.abs(options.marquee.y2 - options.marquee.y1);
    ctx.save();
    ctx.fillStyle = 'rgba(37, 87, 255, 0.08)';
    ctx.strokeStyle = '#2557FF';
    ctx.lineWidth = 1.5 / viewport.zoom;
    ctx.fillRect(mx, my, mw, mh);
    ctx.strokeRect(mx, my, mw, mh);
    ctx.restore();
  }

  ctx.restore();
}

export function hitTestObject(
  worldX: number,
  worldY: number,
  objects: BoardObject[]
): BoardObject | null {
  const byId = new Map(objects.map((o) => [o.id, o]));

  // Check foreground objects first (reverse order = top-most wins)
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (obj.type === 'frame' || obj.type === 'connector') continue;
    if (
      worldX >= obj.x &&
      worldX <= obj.x + obj.w &&
      worldY >= obj.y &&
      worldY <= obj.y + obj.h
    ) {
      return obj;
    }
  }

  // Check connectors by distance to line segment approximation
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (obj.type !== 'connector') continue;
    const { x1, y1, x2, y2 } = getConnectorEndpoints(obj, byId);
    const lenSq = (x2 - x1) ** 2 + (y2 - y1) ** 2;
    if (lenSq < 1) continue;
    const t = Math.max(0, Math.min(1, ((worldX - x1) * (x2 - x1) + (worldY - y1) * (y2 - y1)) / lenSq));
    const px = x1 + t * (x2 - x1);
    const py = y1 + t * (y2 - y1);
    if (Math.hypot(worldX - px, worldY - py) <= 10) return obj;
  }

  // Check frames last (header bar or border area)
  for (let i = objects.length - 1; i >= 0; i--) {
    const obj = objects[i];
    if (obj.type !== 'frame') continue;
    const onHeader =
      worldX >= obj.x &&
      worldX <= obj.x + Math.min(obj.w, 260) &&
      worldY >= obj.y - 16 &&
      worldY <= obj.y + 16;
    const onBorder =
      worldX >= obj.x - 8 &&
      worldX <= obj.x + obj.w + 8 &&
      worldY >= obj.y - 8 &&
      worldY <= obj.y + obj.h + 8 &&
      (worldX <= obj.x + 12 ||
        worldX >= obj.x + obj.w - 12 ||
        worldY <= obj.y + 12 ||
        worldY >= obj.y + obj.h - 12);
    if (onHeader || onBorder) return obj;
  }

  return null;
}

export function hitTestHandle(
  worldX: number,
  worldY: number,
  obj: BoardObject,
  zoom: number
): HandleRect['name'] | null {
  if (obj.type === 'connector') return null;
  const tol = 10 / zoom;
  for (const h of getResizeHandles(obj)) {
    if (Math.abs(worldX - h.x) <= tol && Math.abs(worldY - h.y) <= tol) {
      return h.name;
    }
  }
  return null;
}
