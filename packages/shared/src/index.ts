import { z } from 'zod';
export * from './securityConfig.js';

export const BOARD_ROLES = ['OWNER', 'EDITOR', 'COMMENTER', 'VIEWER'] as const;
export type BoardRole = (typeof BOARD_ROLES)[number];
export const BoardRoleSchema = z.enum(BOARD_ROLES);

export const ROLE_RANK: Record<BoardRole, number> = {
  VIEWER: 1,
  COMMENTER: 2,
  EDITOR: 3,
  OWNER: 4,
};

export function canView(role: BoardRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.VIEWER;
}

export function canComment(role: BoardRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.COMMENTER;
}

export function canEdit(role: BoardRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.EDITOR;
}

export function canManage(role: BoardRole): boolean {
  return ROLE_RANK[role] >= ROLE_RANK.OWNER;
}

export const BOARD_OBJECT_TYPES = [
  'sticky',
  'rect',
  'ellipse',
  'text',
  'connector',
  'frame',
] as const;

export type BoardObjectType = (typeof BOARD_OBJECT_TYPES)[number];
export const BoardObjectTypeSchema = z.enum(BOARD_OBJECT_TYPES);

export const STICKY_PALETTE = [
  { name: 'Butter', hex: '#FFE66D' },
  { name: 'Electric Lime', hex: '#C8F135' },
  { name: 'Coral', hex: '#FF7D6B' },
  { name: 'Cobalt Sky', hex: '#A9C4FF' },
  { name: 'Mint', hex: '#7CE8C4' },
  { name: 'Peach', hex: '#FFB578' },
  { name: 'Lavender', hex: '#DCD3FF' },
  { name: 'Warm Paper', hex: '#FCF9F3' },
] as const;

export const COLLABORATOR_COLORS = [
  '#2557FF',
  '#FF5D47',
  '#0FA974',
  '#FF8A2B',
  '#7A3EFF',
  '#D93870',
  '#0B84A5',
  '#5A7D00',
] as const;

export const BoardObjectSchema = z.object({
  id: z.string().min(1),
  type: BoardObjectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(1),
  h: z.number().finite().min(1),
  text: z.string().default(''),
  color: z.string().min(1).default('#FFE66D'),
  createdAt: z.string(),
  updatedAt: z.string(),
  createdBy: z.string(),
  fromId: z.string().optional(),
  toId: z.string().optional(),
  fromX: z.number().finite().optional(),
  fromY: z.number().finite().optional(),
  fromOffsetX: z.number().finite().optional(),
  fromOffsetY: z.number().finite().optional(),
  toX: z.number().finite().optional(),
  toY: z.number().finite().optional(),
  toOffsetX: z.number().finite().optional(),
  toOffsetY: z.number().finite().optional(),
  strokeColor: z.string().optional(),
  fontSize: z.number().finite().min(8).max(96).optional(),
  label: z.string().optional(),
  parentId: z.string().optional(),
  zIndex: z.number().finite().optional(),
});

export type BoardObject = z.infer<typeof BoardObjectSchema>;

export const CreateBoardObjectSchema = z.object({
  id: z.string().min(1).optional(),
  type: BoardObjectTypeSchema,
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().min(1).default(200),
  h: z.number().finite().min(1).default(150),
  text: z.string().max(10000).default(''),
  color: z.string().min(1).max(32).optional(),
  fromId: z.string().min(1).optional(),
  toId: z.string().min(1).optional(),
  fromX: z.number().finite().optional(),
  fromY: z.number().finite().optional(),
  fromOffsetX: z.number().finite().optional(),
  fromOffsetY: z.number().finite().optional(),
  toX: z.number().finite().optional(),
  toY: z.number().finite().optional(),
  toOffsetX: z.number().finite().optional(),
  toOffsetY: z.number().finite().optional(),
  strokeColor: z.string().max(32).optional(),
  fontSize: z.number().finite().min(8).max(96).optional(),
  label: z.string().max(200).optional(),
  parentId: z.string().min(1).optional(),
  zIndex: z.number().finite().optional(),
});

export type CreateBoardObjectInput = z.infer<typeof CreateBoardObjectSchema>;

export const UpdateBoardObjectSchema = z
  .object({
    type: BoardObjectTypeSchema.optional(),
    x: z.number().finite().optional(),
    y: z.number().finite().optional(),
    w: z.number().finite().min(1).optional(),
    h: z.number().finite().min(1).optional(),
    text: z.string().max(10000).optional(),
    color: z.string().min(1).max(32).optional(),
    fromId: z.string().min(1).nullable().optional(),
    toId: z.string().min(1).nullable().optional(),
    fromX: z.number().finite().nullable().optional(),
    fromY: z.number().finite().nullable().optional(),
    fromOffsetX: z.number().finite().nullable().optional(),
    fromOffsetY: z.number().finite().nullable().optional(),
    toX: z.number().finite().nullable().optional(),
    toY: z.number().finite().nullable().optional(),
    toOffsetX: z.number().finite().nullable().optional(),
    toOffsetY: z.number().finite().nullable().optional(),
    strokeColor: z.string().max(32).nullable().optional(),
    fontSize: z.number().finite().min(8).max(96).nullable().optional(),
    label: z.string().max(200).nullable().optional(),
    parentId: z.string().min(1).nullable().optional(),
    zIndex: z.number().finite().nullable().optional(),
  })
  .strict();

export type UpdateBoardObjectInput = z.infer<typeof UpdateBoardObjectSchema>;

export const BoardCommentSchema = z.object({
  id: z.string().min(1),
  objectId: z.string().nullable().default(null),
  parentId: z.string().nullable().default(null),
  mentionedUserIds: z.array(z.string().min(1)).default([]),
  authorId: z.string(),
  authorName: z.string(),
  authorColor: z.string(),
  text: z.string().min(1).max(2000),
  createdAt: z.string(),
  resolved: z.boolean().default(false),
});

export type BoardComment = z.infer<typeof BoardCommentSchema>;

export const CreateCommentSchema = z.object({
  objectId: z.string().min(1).nullable().optional(),
  parentId: z.string().min(1).nullable().optional(),
  mentionedUserIds: z.array(z.string().min(1)).max(20).default([]),
  text: z.string().trim().min(1).max(2000),
});

export const NotificationSchema = z.object({
  id: z.string().min(1),
  boardId: z.string().min(1),
  boardTitle: z.string(),
  commentId: z.string().min(1),
  objectId: z.string().nullable(),
  actorName: z.string(),
  preview: z.string(),
  createdAt: z.string(),
  readAt: z.string().nullable(),
});

export type Notification = z.infer<typeof NotificationSchema>;

export const RegisterSchema = z.object({
  name: z.string().trim().min(1).max(80),
  email: z.string().trim().email().max(120),
  password: z.string().min(6).max(128),
});

export const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
});

export const CreateWorkspaceSchema = z.object({
  name: z.string().trim().min(1).max(80),
});

export const CreateBoardSchema = z.object({
  workspaceId: z.string().min(1).optional(),
  title: z.string().trim().min(1).max(120),
  description: z.string().max(500).optional(),
  accentColor: z.string().max(32).optional(),
  template: z.enum(['blank', 'brainstorm', 'product-sprint', 'architecture']).optional(),
});

export const UpdateBoardSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(500).optional(),
  accentColor: z.string().max(32).optional(),
});

export const InviteMemberSchema = z.object({
  email: z.string().trim().email(),
  role: BoardRoleSchema,
});

export const CreateSnapshotSchema = z.object({
  label: z.string().trim().min(1).max(120).optional(),
});

// AI Job & Output Schemas (strictly validated before touching Y.Doc)
export const AI_JOB_STATUSES = ['queued', 'processing', 'completed', 'failed'] as const;
export type AiJobStatus = (typeof AI_JOB_STATUSES)[number];

export const AI_JOB_KINDS = ['cluster', 'diagram', 'summary'] as const;
export type AiJobKind = (typeof AI_JOB_KINDS)[number];

export const ClusterRequestSchema = z.object({
  objectIds: z.array(z.string().min(1)).min(2).max(200),
});

export const ClusterGroupSchema = z.object({
  label: z.string().min(1).max(80),
  color: z.string().min(1).max(32),
  objectIds: z.array(z.string().min(1)).min(1),
});

export const ClusterResultSchema = z.object({
  clusters: z.array(ClusterGroupSchema).min(1).max(12),
  rationale: z.string().max(500).optional(),
});

export type ClusterResult = z.infer<typeof ClusterResultSchema>;

export const DiagramRequestSchema = z.object({
  prompt: z.string().trim().min(3).max(2000),
});

export const DiagramNodeSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  type: z.enum(['rect', 'ellipse', 'sticky']).default('rect'),
  color: z.string().max(32).optional(),
});

export const DiagramEdgeSchema = z.object({
  from: z.string().min(1).max(64),
  to: z.string().min(1).max(64),
  label: z.string().max(80).optional(),
});

export const DiagramResultSchema = z.object({
  title: z.string().min(1).max(120),
  nodes: z.array(DiagramNodeSchema).min(1).max(30),
  edges: z.array(DiagramEdgeSchema).max(60),
});

export type DiagramResult = z.infer<typeof DiagramResultSchema>;

export const SummaryResultSchema = z.object({
  summary: z.string().min(1).max(2000),
  keyDecisions: z.array(z.string().max(300)).max(20),
  actionItems: z.array(z.string().max(300)).max(20),
  openQuestions: z.array(z.string().max(300)).max(20),
  groundedCount: z.number().int().min(0),
});

export type SummaryResult = z.infer<typeof SummaryResultSchema>;

export interface EvalSessionResponse {
  board_id: string;
  owner_token: string;
  editor_token: string;
  commenter_token: string;
  viewer_token: string;
}

export interface CollaboratorPresence {
  clientId: number;
  userId: string;
  name: string;
  color: string;
  role: BoardRole;
  cursor?: { x: number; y: number } | null;
  selectedIds?: string[];
}
