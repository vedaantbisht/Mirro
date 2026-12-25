import { describe, it, expect } from 'vitest';
import {
  mockClusterNotes,
  mockGenerateDiagram,
  mockSummarizeBoard,
} from '../apps/worker/src/aiProviders.js';

describe('AI mock provider (Zod-validated & grounded)', () => {
  it('clusters notes without dropping any original note ID', () => {
    const notes = [
      { id: 'n1', text: 'AI clustering helps organize boards', type: 'sticky', color: '#FFE66D' },
      { id: 'n2', text: 'Live cursor presence feels great', type: 'sticky', color: '#C8F135' },
      { id: 'n3', text: 'Should we add PNG export?', type: 'sticky', color: '#FF7D6B' },
      { id: 'n4', text: 'Action: Ship demo by Friday', type: 'sticky', color: '#7CE8C4' },
    ];
    const result = mockClusterNotes(notes);
    const allIds = result.clusters.flatMap((c) => c.objectIds).sort();
    expect(allIds).toEqual(['n1', 'n2', 'n3', 'n4']);
  });

  it('generates structured diagram from natural language arrows', () => {
    const result = mockGenerateDiagram('Signup -> Verify Email -> Create Board -> Invite Team');
    expect(result.nodes.length).toBeGreaterThanOrEqual(3);
    expect(result.edges.length).toBeGreaterThanOrEqual(2);
  });

  it('produces grounded summary without inventing decisions or assignees', () => {
    const result = mockSummarizeBoard(
      [
        { id: '1', type: 'sticky', text: 'Random brainstorm idea about colors' },
        { id: '2', type: 'sticky', text: 'Should we support keyboard shortcuts?' },
      ],
      []
    );
    expect(result.keyDecisions).toEqual([]);
    expect(result.actionItems).toEqual([]);
    expect(result.openQuestions).toEqual(['Should we support keyboard shortcuts?']);
    expect(result.groundedCount).toBe(2);
  });
});
