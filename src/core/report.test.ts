/** カードに乗せる採点は、タイミングの語 (ジャスト/早め/遅め) だけを持つ */
import { describe, expect, it } from 'vitest';
import { cardVerdict } from './report';
import type { SegmentResult } from './types';

function result(over: Partial<SegmentResult> = {}): SegmentResult {
  return { s: 0, chord: 'C', off: 0, ...over };
}

describe('cardVerdict', () => {
  it('音が拾えなければ「聞こえず」', () => {
    expect(cardVerdict(result({ off: null }))).toEqual({ tone: 'miss', label: '聞こえず' });
  });

  it('ズレの大きさで tone が変わる', () => {
    expect(cardVerdict(result({ off: 0.02 })).tone).toBe('good');
    expect(cardVerdict(result({ off: -0.05 })).tone).toBe('good');
    expect(cardVerdict(result({ off: 0.08 })).tone).toBe('warn');
    expect(cardVerdict(result({ off: -0.2 })).tone).toBe('miss');
  });

  it('遅れは「遅め」、先走りは「早め」、範囲内は「ジャスト」', () => {
    expect(cardVerdict(result({ off: 0.15 })).label).toBe('遅め');
    expect(cardVerdict(result({ off: -0.15 })).label).toBe('早め');
    expect(cardVerdict(result({ off: 0.01 })).label).toBe('ジャスト');
  });
});
