import {
  ClusterResultSchema,
  DiagramResultSchema,
  SummaryResultSchema,
  type ClusterResult,
  type DiagramResult,
  type SummaryResult,
} from '@mirro/shared';

export interface NoteInput {
  id: string;
  text: string;
  type: string;
  color: string;
}

export interface SummaryObjectInput {
  id: string;
  type: string;
  text: string;
}

export interface SummaryCommentInput {
  text: string;
  author: string;
}

const CLUSTER_COLORS = ['#E9F7B6', '#E4ECFF', '#FFE6DE', '#DFF7EE', '#EFE9DD', '#EFE8FF'];

const THEME_KEYWORDS: Array<{ label: string; words: string[] }> = [
  { label: 'AI & Automation', words: ['ai', 'cluster', 'summary', 'diagram', 'prompt', 'llm', 'gemini', 'auto', 'smart'] },
  { label: 'Collaboration & Sync', words: ['live', 'cursor', 'sync', 'offline', 'team', 'share', 'collab', 'audio', 'huddle', 'comment', 'real-time', 'realtime'] },
  { label: 'Actions & Delivery', words: ['action', 'ship', 'launch', 'build', 'demo', 'friday', 'todo', 'fix', 'test', 'release', 'milestone'] },
  { label: 'Open Questions', words: ['?', 'should', 'question', 'risk', 'maybe', 'how', 'why', 'limit', 'export', 'decide'] },
  { label: 'User Signals', words: ['user', 'love', 'hate', 'feedback', 'research', 'customer', 'pain', 'onboarding', 'ux', 'design'] },
];

export function mockClusterNotes(notes: NoteInput[]): ClusterResult {
  const buckets = new Map<string, NoteInput[]>();

  for (const note of notes) {
    const lower = note.text.toLowerCase();
    let matchedLabel = 'Core Ideas';
    let bestScore = 0;

    for (const theme of THEME_KEYWORDS) {
      const score = theme.words.reduce((acc, w) => (lower.includes(w) ? acc + 1 : acc), 0);
      if (score > bestScore) {
        bestScore = score;
        matchedLabel = theme.label;
      }
    }

    if (!buckets.has(matchedLabel)) buckets.set(matchedLabel, []);
    buckets.get(matchedLabel)!.push(note);
  }

  // If everything fell into one bucket and we have >= 4 notes, split into 2 balanced groups by position/order
  if (buckets.size === 1 && notes.length >= 4) {
    const half = Math.ceil(notes.length / 2);
    buckets.clear();
    buckets.set('Theme A — Primary', notes.slice(0, half));
    buckets.set('Theme B — Secondary', notes.slice(half));
  }

  const clusters = Array.from(buckets.entries()).map(([label, items], idx) => ({
    label,
    color: CLUSTER_COLORS[idx % CLUSTER_COLORS.length],
    objectIds: items.map((i) => i.id),
  }));

  return ClusterResultSchema.parse({
    clusters,
    rationale: `Grouped ${notes.length} notes into ${clusters.length} thematic clusters based on note text (mock provider).`,
  });
}

export function mockGenerateDiagram(prompt: string): DiagramResult {
  const cleaned = prompt.trim();
  const title = cleaned.length > 52 ? `${cleaned.slice(0, 49)}...` : cleaned;

  // Support explicit arrow / comma / step phrasing from user prompt
  const splitters = /\s*(?:->|→|then|,|;|\n)\s*/i;
  const parts = cleaned
    .split(splitters)
    .map((p) => p.replace(/^(create|build|draw|show|diagram|flowchart|flow|for|a|an|the)\s+/i, '').trim())
    .filter((p) => p.length > 1)
    .slice(0, 8);

  const palette = ['#FFE66D', '#C8F135', '#A9C4FF', '#7CE8C4', '#FFB578', '#DCD3FF'];

  if (parts.length >= 3) {
    const nodes = parts.map((label, idx) => ({
      id: `n${idx + 1}`,
      label: label.slice(0, 44),
      type: (idx === 0 || idx === parts.length - 1 ? 'ellipse' : 'rect') as 'rect' | 'ellipse',
      color: palette[idx % palette.length],
    }));
    const edges = nodes.slice(0, -1).map((n, idx) => ({
      from: n.id,
      to: nodes[idx + 1].id,
      label: idx === 0 ? 'start' : 'next',
    }));
    return DiagramResultSchema.parse({ title: title || 'Generated Flowchart', nodes, edges });
  }

  // Otherwise produce a grounded architecture / workflow breakdown tailored to keywords
  const lower = cleaned.toLowerCase();
  if (lower.includes('auth') || lower.includes('login') || lower.includes('signup')) {
    return DiagramResultSchema.parse({
      title: 'Authentication Flow',
      nodes: [
        { id: 'n1', label: 'Client Sign-In', type: 'ellipse', color: '#FFE66D' },
        { id: 'n2', label: 'Validate Credentials', type: 'rect', color: '#A9C4FF' },
        { id: 'n3', label: 'Verify Password Hash', type: 'rect', color: '#C8F135' },
        { id: 'n4', label: 'Issue Signed Token', type: 'rect', color: '#7CE8C4' },
        { id: 'n5', label: 'Reject (401)', type: 'rect', color: '#FF7D6B' },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: 'POST' },
        { from: 'n2', to: 'n3', label: 'ok' },
        { from: 'n3', to: 'n4', label: 'match' },
        { from: 'n3', to: 'n5', label: 'mismatch' },
      ],
    });
  }

  if (lower.includes('checkout') || lower.includes('payment') || lower.includes('order')) {
    return DiagramResultSchema.parse({
      title: 'Order Checkout Flow',
      nodes: [
        { id: 'n1', label: 'Cart Review', type: 'ellipse', color: '#FFE66D' },
        { id: 'n2', label: 'Address & Tax', type: 'rect', color: '#A9C4FF' },
        { id: 'n3', label: 'Payment Check', type: 'rect', color: '#FFB578' },
        { id: 'n4', label: 'Order Confirmed', type: 'ellipse', color: '#7CE8C4' },
      ],
      edges: [
        { from: 'n1', to: 'n2', label: 'proceed' },
        { from: 'n2', to: 'n3', label: 'pay' },
        { from: 'n3', to: 'n4', label: 'approved' },
      ],
    });
  }

  return DiagramResultSchema.parse({
    title: title || 'Process Flow',
    nodes: [
      { id: 'n1', label: `Input:\n${cleaned.slice(0, 28)}`, type: 'ellipse', color: '#FFE66D' },
      { id: 'n2', label: 'Core Step\nAnalyze & Validate', type: 'rect', color: '#A9C4FF' },
      { id: 'n3', label: 'Process & Sync', type: 'rect', color: '#C8F135' },
      { id: 'n4', label: 'Output & Review', type: 'ellipse', color: '#7CE8C4' },
    ],
    edges: [
      { from: 'n1', to: 'n2', label: 'trigger' },
      { from: 'n2', to: 'n3', label: 'valid' },
      { from: 'n3', to: 'n4', label: 'done' },
    ],
  });
}

/**
 * Grounded extractive summary — NEVER invents assignees, deadlines, or decisions.
 */
export function mockSummarizeBoard(
  objects: SummaryObjectInput[],
  comments: SummaryCommentInput[]
): SummaryResult {
  const textItems = objects
    .map((o) => ({ ...o, text: o.text.trim() }))
    .filter((o) => o.text.length > 0);

  const commentTexts = comments.map((c) => c.text.trim()).filter((t) => t.length > 0);
  const allTexts = [...textItems.map((i) => i.text), ...commentTexts];

  const keyDecisions = allTexts
    .filter((t) => /^(decision|decided|agreed|confirmed)[:\s]/i.test(t) || /\bwe decided\b|\bagreed to\b/i.test(t))
    .slice(0, 8);

  const actionItems = allTexts
    .filter((t) => /^(action|todo|next step|task)[:\s]/i.test(t) || /\baction item\b/i.test(t))
    .slice(0, 8);

  const openQuestions = allTexts
    .filter((t) => t.includes('?') || /^(open question|question|tbd)[:\s]/i.test(t))
    .slice(0, 8);

  const typeCounts = new Map<string, number>();
  for (const o of objects) {
    typeCounts.set(o.type, (typeCounts.get(o.type) ?? 0) + 1);
  }
  const countsDesc = Array.from(typeCounts.entries())
    .map(([t, c]) => `${c} ${t}${c === 1 ? '' : 's'}`)
    .join(', ');

  const summary =
    allTexts.length === 0
      ? 'This board does not contain any text content yet. Add sticky notes, shapes, or comments to generate a grounded summary.'
      : `Board contains ${objects.length} objects (${countsDesc || 'empty'}) and ${comments.length} comment${comments.length === 1 ? '' : 's'}. Found ${keyDecisions.length} explicit decision${keyDecisions.length === 1 ? '' : 's'}, ${actionItems.length} action item${actionItems.length === 1 ? '' : 's'}, and ${openQuestions.length} open question${openQuestions.length === 1 ? '' : 's'} directly in the board text.`;

  return SummaryResultSchema.parse({
    summary,
    keyDecisions,
    actionItems,
    openQuestions,
    groundedCount: allTexts.length,
  });
}

async function callGeminiJson(prompt: string, apiKey: string, model: string): Promise<unknown> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: 'application/json',
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const raw = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!raw) throw new Error('Gemini returned empty response');
  return JSON.parse(raw);
}

export async function geminiClusterNotes(
  notes: NoteInput[],
  apiKey: string,
  model: string
): Promise<ClusterResult> {
  const prompt = `Group these whiteboard sticky notes into 2 to 6 meaningful thematic clusters. Every original note id must appear in exactly one cluster. Do not omit or invent note ids.
Return JSON strictly matching: { "clusters": [{ "label": string, "color": "#hex pastel", "objectIds": string[] }], "rationale": string }.
Notes:
${JSON.stringify(notes.map((n) => ({ id: n.id, text: n.text })))}`;
  const raw = await callGeminiJson(prompt, apiKey, model);
  return ClusterResultSchema.parse(raw);
}

export async function geminiGenerateDiagram(
  userPrompt: string,
  apiKey: string,
  model: string
): Promise<DiagramResult> {
  const prompt = `Convert the following description into a clean flowchart diagram with 3 to 12 nodes and directed edges.
Return JSON strictly matching: { "title": string, "nodes": [{ "id": string, "label": string, "type": "rect" | "ellipse" | "sticky", "color": "#hex" }], "edges": [{ "from": string, "to": string, "label": string }] }.
Description: ${userPrompt}`;
  const raw = await callGeminiJson(prompt, apiKey, model);
  return DiagramResultSchema.parse(raw);
}

export async function geminiSummarizeBoard(
  objects: SummaryObjectInput[],
  comments: SummaryCommentInput[],
  apiKey: string,
  model: string
): Promise<SummaryResult> {
  const prompt = `Summarize this whiteboard strictly using the provided content. NEVER invent assignees, deadlines, or decisions that are not explicitly written. If none exist for a category, return an empty array.
Return JSON strictly matching: { "summary": string, "keyDecisions": string[], "actionItems": string[], "openQuestions": string[], "groundedCount": number }.
Objects: ${JSON.stringify(objects.slice(0, 200))}
Comments: ${JSON.stringify(comments.slice(0, 100))}`;
  const raw = await callGeminiJson(prompt, apiKey, model);
  return SummaryResultSchema.parse(raw);
}
