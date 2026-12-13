/**
 * 採点結果を日本語の文言にする。表示の都合だけを持ち、React には依存しない。
 */
import { TUNE_OK_CENTS } from './pitch';
import { totalBeats, type Timeline } from './timeline';
import { median, timingClass } from './timing';
import type { RhythmTally, SegmentResult, SessionResult, TickInfo } from './types';

/**
 * 画面の上に出す「いまどこか」。
 * 終わりが決まっている楽譜は小節で、止めるまで繰り返す進行は残り時間で言う
 */
export function phaseText(tl: Timeline, tick: TickInfo | null): string {
  if (!tick) return '最初のコード';
  if (tick.lead || tick.beat < 0) return 'カウントイン';
  const total = totalBeats(tl);
  if (total != null) {
    const bar = Math.min(Math.floor(tick.beat / tl.barBeats) + 1, Math.ceil(total / tl.barBeats));
    return `${bar} / ${Math.ceil(total / tl.barBeats)} 小節`;
  }
  if (tick.leftSec != null) {
    return `残り ${Math.floor(tick.leftSec / 60)}:${String(Math.floor(tick.leftSec % 60)).padStart(2, '0')}`;
  }
  return `${tick.slot + 1} コード目`;
}

/**
 * チューナーの一言。cents は開放弦からのズレで、負なら弦が低い。
 * ペグは締めると音が上がるので、低いときが「締める」
 */
export function describeTuning(cents: number): { text: string; tone: 'good' | 'warn' | 'miss' } {
  const a = Math.abs(cents);
  if (a <= TUNE_OK_CENTS) return { text: 'ぴったりです', tone: 'good' };
  const peg = cents < 0 ? '締める' : 'ゆるめる';
  if (a <= 25) return { text: `あと少し。ペグをほんの少し${peg}`, tone: 'warn' };
  return { text: `${cents < 0 ? '低い' : '高い'}です。ペグを${peg}`, tone: 'miss' };
}

export type ResultText = {
  /** 「C: ジャスト (+12ms)」 */
  timing: string;
  tone: 'good' | 'warn' | 'miss';
};

export function describeResult(r: SegmentResult): ResultText {
  let timing: string;
  let tone: ResultText['tone'];
  if (r.off == null) {
    timing = 'チェンジの音が聞こえなかった';
    tone = 'miss';
  } else {
    const ms = Math.round(r.off * 1000);
    tone = timingClass(ms);
    const word = tone === 'good' ? 'ジャスト' : ms > 0 ? '遅め' : '早め';
    timing = `${word} (${ms > 0 ? '+' : ''}${ms}ms)`;
  }

  return { timing: `${r.chord}: ${timing}`, tone };
}

/** レーンのカードに直接のせる、ひと目ぶんの採点 */
export type CardVerdict = {
  tone: ResultText['tone'];
  /** 「ジャスト」「早め」「遅め」、音が拾えなければ「聞こえず」 */
  label: string;
};

export function cardVerdict(r: SegmentResult): CardVerdict {
  if (r.off == null) return { tone: 'miss', label: '聞こえず' };
  const ms = Math.round(r.off * 1000);
  const tone = timingClass(ms);
  return { tone, label: tone === 'good' ? 'ジャスト' : ms > 0 ? '遅め' : '早め' };
}

/** コードごとの入りの結果。heard は入りの音を拾えた回数 */
export type ChordBreakdown = { chord: string; notes: string; heard: number; n: number };

/** ストロークの採点。粒の揃いは、拾えた音の強さのばらつきで見る */
export type RhythmSummary = {
  expected: number;
  played: number;
  extra: number;
  /** 拾えた割合 (%) */
  playRate: number;
  meanAbs: number | null;
  /** 強さのばらつき (変動係数)。小さいほど粒が揃っている */
  spread: number | null;
  evenness: string;
};

export type SessionSummary = {
  total: number;
  /** 鳴らせた率 (%)。打点が決まっていれば1打ごと、そうでなければコードの入りで数える */
  playRate: number;
  rhythm: RhythmSummary | null;
  /** 拍とのズレ (ms) の一覧。自動補正に使う */
  offsets: number[];
  /** ズレの絶対値の平均 */
  meanAbs: number | null;
  /** ズレの中央値。符号が偏っていれば機器の遅延を疑う */
  median: number | null;
  perChord: ChordBreakdown[];
};

export function summarize({ results, rhythm }: SessionResult): SessionSummary | null {
  if (!results.length) return null;
  const offsets = results.filter((r) => r.off != null).map((r) => r.off! * 1000);
  const meanAbs = offsets.length ? offsets.reduce((s, v) => s + Math.abs(v), 0) / offsets.length : null;
  const med = offsets.length ? median(offsets) : null;

  const per = new Map<string, { n: number; heard: number }>();
  for (const r of results) {
    let p = per.get(r.chord);
    if (!p) per.set(r.chord, (p = { n: 0, heard: 0 }));
    p.n++;
    if (r.off != null) p.heard++;
  }
  const perChord: ChordBreakdown[] = [...per].map(([chord, p]) => ({
    chord,
    notes: p.heard < p.n ? `入りの音なし ${p.n - p.heard}回` : '問題なし',
    heard: p.heard,
    n: p.n,
  }));

  const rs = summarizeRhythm(rhythm);
  return {
    total: results.length,
    playRate: rs ? rs.playRate : Math.round((offsets.length / results.length) * 100),
    rhythm: rs,
    offsets,
    meanAbs,
    median: med,
    perChord,
  };
}

function summarizeRhythm(t: RhythmTally | null): RhythmSummary | null {
  if (!t || !t.expected) return null;
  const meanAbs = t.offsets.length ? t.offsets.reduce((s, v) => s + Math.abs(v), 0) / t.offsets.length : null;
  let spread: number | null = null;
  if (t.levels.length >= 4) {
    const mean = t.levels.reduce((s, v) => s + v, 0) / t.levels.length;
    const varia = t.levels.reduce((s, v) => s + (v - mean) * (v - mean), 0) / t.levels.length;
    spread = mean > 0.02 ? Math.sqrt(varia) / mean : null;
  }
  return {
    expected: t.expected,
    played: t.played,
    extra: t.extra,
    playRate: Math.round((t.played / t.expected) * 100),
    meanAbs,
    spread,
    evenness: spread == null ? '…' : spread < 0.2 ? '揃っている' : spread < 0.4 ? 'ややばらつく' : 'ばらつく',
  };
}
