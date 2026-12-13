/**
 * 楽譜 (コード譜) を JSON で受け取り、タイムラインのスロットと打点に落とす。
 *
 * 書式は docs/score-format.md。要は「1小節 = 1つの文字列」で、
 * 小節の中にコードを並べると等分し、"." は前のコードを伸ばす。
 * ストロークは "D-DU-UDU" のような文字列で、文字数がそのまま小節の分割数になる。
 * 「|」で区切ると小節ごとに順番に当たるので、2小節で1周するパターンも書ける。
 *
 *   { "title": "きらきら星", "bpm": 90, "strum": "D-DU-UDU",
 *     "sections": [{ "name": "Aメロ", "repeat": 2, "bars": ["C", "F C"] }] }
 *
 * 主旋律は melody に、bars と同じ数の小節を並べる。"E5:4 G5:2 -:2 ~:8" のように
 * 「音名:16分音符の数」で書き、"-" は休み、"~" は前の音を伸ばす。
 *
 * 1弦ずつ弾くところは tab に、bars と同じ数の小節を並べる。"1/3:4 4/0+3/0:4 -:8" のように
 * 「弦/フレット:16分音符の数」で書き、"+" でつなぐと同時に鳴らす。"1/h5" "2/5b7" のように技法も書ける。
 * tab のあるセクションは strum を使わない。小節の中でストロークしたいところは "D" "U" "x" を置く。
 *
 * 長さに t を付けると3連符 ("2t" は8分の3連)。"swing": true で8分の裏を跳ねさせる。
 *
 * 書くのは Claude で、読めなかったときはこのエラー文をそのまま投げ返して直す。
 * だから「何小節目の何が悪いか」を、途中で止めずに全部返す。
 */
import { CHORDS, HARMONIC, LIB } from './chords';
import { makeTimeline, type Hit, type Note, type Pick, type Slot, type Stroke, type Tech, type Timeline } from './timeline';

export type Score = {
  title: string;
  /** 絞り込みで当てる別名。ローマ字や読み仮名、原題など */
  keywords: string[];
  /** 楽譜が指定するテンポ。無ければ null で、いまの設定のまま */
  bpm: number | null;
  beatsPerBar: number;
  /** 曲全体を通す回数 */
  repeat: number;
  /** 1周ぶんのコード */
  slots: Slot[];
  /** 1周ぶんの打点。ストローク指定が無ければ空 */
  hits: Hit[];
  /** 1周ぶんの、右手で弾かない TAB 譜の音と、音を止める休み */
  legato: Hit[];
  /** 1周ぶんの主旋律。書いてなければ空 */
  notes: Note[];
  /** 1周ぶんの小節数 (セクションの繰り返しを展開したあと) */
  bars: number;
  /** 出てきた順の、使われているコード */
  chords: string[];
  /**
   * 画面に出すストローク。2小節以上で1周するパターンは "…|…" でつないである。
   * セクションごとに違えば null
   */
  strum: string | null;
  sections: { name: string; bars: number; repeat: number }[];
};

export type ParseResult = { ok: true; score: Score } | { ok: false; error: string };

/** 前のコードを伸ばす記号 */
const HOLD = ['.', '-', '%'];
/** ストロークの休み */
const REST = ['-', '.', '_'];
const MAX_BARS = 400;
const MAX_ERRORS = 6;
const DEFAULT_TITLE = '名前のない楽譜';
/** 拍をここまで割れる。16分より細かい位置には置けない */
const GRID_DIV = 4;
/** 主旋律と TAB 譜の長さは、16分音符をさらに3つに割った単位で数える。3連符を書けるようにするため */
const UNIT = 3;
/** 主旋律の休みと、前の音を伸ばす記号 */
const MELODY_REST = '-';
const MELODY_TIE = '~';
const NOTE_NAME = /^([A-G])([#b]?)(-?\d)$/;
const PITCH_CLASS: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/**
 * TAB 譜の1音。弦は 1 (A) 〜 4 (G)。
 * x はブラッシング、<12> はハーモニクス、h/p/s は前の音からのハンマリング・プリング・スライド、
 * 5b7 は5フレットから7フレットの高さまでのベンド、3v はビブラート
 */
const TAB_PICK = /^([1-4])\/(?:(x)|<(\d{1,2})>|([hps])(\d{1,2})|(\d{1,2})(?:b(\d{1,2})|(v))?)$/;
const TAB_FORMS =
  '1弦の3フレットは "1/3"、同時は "4/0+3/0"、休みは "-"、伸ばすのは "~"、ストロークは "D" "U" "x"。' +
  '技法はハンマリング "1/h5"、プリング "1/p3"、スライド "1/s5"、ベンド "2/5b7"、ビブラート "1/3v"、ハーモニクス "1/<12>"、ブラッシング "1/x"';
const TAB_STROKE: Record<string, Stroke> = { D: 'D', U: 'U', x: 'x', '↓': 'D', '↑': 'U' };
const SLUR: Record<string, Tech> = { h: 'hammer', p: 'pull', s: 'slide' };
const MAX_FRET = 15;
const MAX_BEND = 3;

const err = (error: string): ParseResult => ({ ok: false, error });

type RawSection = {
  name: string;
  bars: string[];
  repeat: number;
  strum: string[] | null;
  melody: string[] | null;
  tab: string[] | null;
  swing: boolean;
};

export function parseScore(text: string): ParseResult {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return err(`JSON として読めません。${e instanceof Error ? e.message : ''}`);
  }
  // 小節だけの配列も受ける。["C", "F"] と書けば、あとは既定値
  const obj: Record<string, unknown> = Array.isArray(raw)
    ? { bars: raw }
    : typeof raw === 'object' && raw !== null
      ? (raw as Record<string, unknown>)
      : {};
  if (!('bars' in obj) && !('sections' in obj))
    return err('bars か sections がありません。小節を並べた配列を入れてください。');

  const beatsPerBar = intField(obj.beatsPerBar, 4, 1, 16);
  if (beatsPerBar == null) return err('beatsPerBar は 1〜16 の整数にしてください。');
  const repeat = intField(obj.repeat, 1, 1, 16);
  if (repeat == null) return err('repeat は 1〜16 の整数にしてください。');
  let bpm: number | null = null;
  if (obj.bpm != null) {
    if (typeof obj.bpm !== 'number' || !Number.isFinite(obj.bpm) || obj.bpm < 30 || obj.bpm > 240)
      return err('bpm は 30〜240 の数字にしてください。');
    bpm = Math.round(obj.bpm);
  }
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim() : DEFAULT_TITLE;
  const kw = obj.keywords == null ? [] : Array.isArray(obj.keywords) ? obj.keywords : [obj.keywords];
  if (!kw.every((k) => typeof k === 'string'))
    return err('keywords は文字列か、文字列の配列にしてください。');
  const keywords = (kw as string[]).map((k) => k.trim()).filter(Boolean);

  const top = readStrum(obj.strum, beatsPerBar, 'strum');
  if (!top.ok) return err(top.error);

  if (obj.swing != null && typeof obj.swing !== 'boolean') return err(BAD_SWING);
  const sections = readSections(obj, beatsPerBar, top.strum, obj.swing === true);
  if (typeof sections === 'string') return err(sections);

  const slots: Slot[] = [];
  /** slots[i] が始まる拍。TAB 譜の中のストロークが、どのコードを鳴らすかを引くのに使う */
  const slotStart: number[] = [];
  const chordAt = (b: number): string | null => {
    for (let i = slots.length - 1; i >= 0; i--) if (slotStart[i] <= b + 1e-9) return slots[i].chord;
    return null;
  };
  const hits: Hit[] = [];
  const legato: Hit[] = [];
  /** 弦ごとに、いま鳴っているフレット。ハンマリングなどの移る元になる。休みや別の弾き方で切れる */
  const ringing: (number | null)[] = [null, null, null, null];
  const notes: Note[] = [];
  /** "~" で伸ばす相手。休みを挟むと切れる */
  let lastNote: Note | null = null;
  const errors: string[] = [];
  const unknown = new Set<string>();
  let beat = 0;
  let barNo = 0;

  for (const sec of sections) {
    for (let r = 0; r < sec.repeat; r++) {
      for (let bi = 0; bi < sec.bars.length; bi++) {
        const bar = sec.bars[bi];
        barNo++;
        const place = (b: number): number => (sec.swing ? swingBeat(b) : b);
        const where = sec.name ? `${sec.name} ${barNo}小節目` : `${barNo}小節目`;
        const tokens = bar.split(/\s+/).filter(Boolean);
        if ((beatsPerBar * GRID_DIV) % tokens.length !== 0) {
          push(errors, `${where}「${bar}」: ${beatsPerBar}拍を${tokens.length}個に割れません。"C . F" のように "." で位置を作ってください。`);
        } else {
          const beats = beatsPerBar / tokens.length;
          for (let i = 0; i < tokens.length; i++) {
            const t = tokens[i];
            if (HOLD.includes(t)) {
              const prev = slots[slots.length - 1];
              if (!prev) push(errors, `${where}: 先頭に「${t}」は置けません。伸ばす元のコードがありません。`);
              else prev.beats += beats;
            } else if (CHORDS[t]) {
              slots.push({ chord: t, beats });
              slotStart.push(beat + i * beats);
            } else {
              unknown.add(t);
            }
          }
        }
        if (sec.tab) {
          const bar = sec.tab[bi];
          const tokens = readTabBar(bar, beatsPerBar);
          if (typeof tokens === 'string') push(errors, `${where} の tab「${bar}」: ${tokens}`);
          else {
            let at = beat;
            for (const t of tokens) {
              const b = place(at);
              if (t.kind === 'rest') {
                legato.push({ beat: b, dir: 'P', picks: [] });
                ringing.fill(null);
              } else if (t.kind === 'stroke') {
                hits.push({ beat: b, dir: t.dir });
                const c = chordAt(at);
                for (let s = 0; s < 4; s++) ringing[s] = t.dir === 'x' || !c ? null : CHORDS[c][s];
              } else if (t.kind === 'picks') {
                const msg = slur(t.picks, ringing);
                if (msg) push(errors, `${where} の tab「${bar}」: ${msg}`);
                (t.picks.some((p) => !isSlur(p)) ? hits : legato).push({ beat: b, dir: 'P', picks: t.picks });
              }
              at += t.beats;
            }
          }
        } else if (sec.strum) {
          // パターンが複数あれば、小節の並びの先頭から順に当てる。
          // 繰り返しのたびに先頭へ戻るので、2小節パターンが途中でずれない
          const pat = sec.strum[bi % sec.strum.length];
          const step = beatsPerBar / pat.length;
          for (let i = 0; i < pat.length; i++) {
            const c = pat[i];
            if (!REST.includes(c)) hits.push({ beat: place(beat + i * step), dir: c as Stroke });
          }
        }
        if (!sec.tab) ringing.fill(null);
        if (sec.melody) {
          const bar = sec.melody[bi];
          const tokens = readMelodyBar(bar, beatsPerBar);
          if (typeof tokens === 'string') push(errors, `${where} の melody「${bar}」: ${tokens}`);
          else {
            let at = beat;
            for (const t of tokens) {
              const len = place(at + t.beats) - place(at);
              if (t.midi === MELODY_TIE) {
                if (lastNote) lastNote.beats += len;
                else push(errors, `${where} の melody「${bar}」: 伸ばす元の音がありません。`);
              } else if (t.midi === MELODY_REST) {
                lastNote = null;
              } else {
                lastNote = { beat: place(at), beats: len, midi: t.midi };
                notes.push(lastNote);
              }
              at += t.beats;
            }
          }
        } else {
          lastNote = null;
        }
        beat += beatsPerBar;
      }
    }
  }

  if (unknown.size)
    push(errors, `使えないコードがあります: ${[...unknown].join(' ')}\n使えるのは ${LIB.join(' ')} です。`);
  if (!barNo) return err('小節がありません。');
  if (barNo > MAX_BARS) return err(`小節が多すぎます (${barNo})。${MAX_BARS} まで。`);
  if (errors.length) return err(errors.join('\n'));
  if (!slots.length) return err('コードがありません。');

  const strums = new Set(sections.map((s) => (s.strum ?? []).join(' | ')));
  return {
    ok: true,
    score: {
      title,
      keywords,
      bpm,
      beatsPerBar,
      repeat,
      slots,
      hits,
      legato,
      notes,
      bars: barNo,
      chords: [...new Set(slots.map((s) => s.chord))],
      strum: strums.size === 1 ? ([...strums][0] || null) : null,
      sections: sections.map((s) => ({ name: s.name, bars: s.bars.length, repeat: s.repeat })),
    },
  };
}

/** 楽譜は「通す回数が決まっているタイムライン」 */
export function scoreTimeline(score: Score): Timeline {
  return makeTimeline(score.slots, {
    barBeats: score.beatsPerBar,
    cycles: score.repeat,
    hits: score.hits,
    notes: score.notes,
    legato: score.legato,
  });
}

function push(errors: string[], msg: string): void {
  if (errors.length < MAX_ERRORS && !errors.includes(msg)) errors.push(msg);
}

/** sections が無ければ、bars 全体を1つのセクションとして扱う */
function readSections(
  obj: Record<string, unknown>,
  beatsPerBar: number,
  topStrum: string[] | null,
  topSwing: boolean,
): RawSection[] | string {
  if (!('sections' in obj)) {
    const bars = flattenBars(obj.bars);
    if (typeof bars === 'string') return bars;
    const melody = readMelody(obj, bars.length);
    if (typeof melody === 'string') return melody;
    const tab = readTab(obj, bars.length);
    if (typeof tab === 'string') return tab;
    if (tab && topStrum) return BOTH_STRUM_TAB;
    return [{ name: '', bars, repeat: 1, strum: topStrum, melody, tab, swing: topSwing }];
  }
  if (!Array.isArray(obj.sections)) return 'sections は配列にしてください。';
  const out: RawSection[] = [];
  for (let i = 0; i < obj.sections.length; i++) {
    const s = obj.sections[i];
    if (typeof s !== 'object' || s === null || Array.isArray(s))
      return `sections の ${i + 1} 番目が { } になっていません。`;
    const sec = s as Record<string, unknown>;
    const name = typeof sec.name === 'string' ? sec.name.trim() : '';
    const where = name || `sections の ${i + 1} 番目`;
    if (!('bars' in sec)) return `${where}: bars がありません。`;
    const bars = flattenBars(sec.bars);
    if (typeof bars === 'string') return `${where}: ${bars}`;
    const repeat = intField(sec.repeat, 1, 1, 16);
    if (repeat == null) return `${where}: repeat は 1〜16 の整数にしてください。`;
    let strum = topStrum;
    if ('strum' in sec) {
      const r = readStrum(sec.strum, beatsPerBar, `${where} の strum`);
      if (!r.ok) return r.error;
      strum = r.strum;
    }
    const melody = readMelody(sec, bars.length);
    if (typeof melody === 'string') return `${where}: ${melody}`;
    const tab = readTab(sec, bars.length);
    if (typeof tab === 'string') return `${where}: ${tab}`;
    if (tab && sec.strum != null) return `${where}: ${BOTH_STRUM_TAB}`;
    if (sec.swing != null && typeof sec.swing !== 'boolean') return `${where}: ${BAD_SWING}`;
    const swing = typeof sec.swing === 'boolean' ? sec.swing : topSwing;
    // 全体の strum は、tab のあるセクションには当てない
    out.push({ name, bars, repeat, strum: tab ? null : strum, melody, tab, swing });
  }
  return out;
}

type StrumResult = { ok: true; strum: string[] | null } | { ok: false; error: string };

/**
 * ストロークを正規化する。1つのパターンの文字数が、その小節の分割数になる。
 *
 * 小節は `bars` と同じく「|」で区切るか、配列で並べる。2つ以上あると、
 * 小節の並びの先頭から順に当てていく。ボサノバのように1周が2小節ある
 * パターンは、これで書く。
 *
 *   "D-D--U-- | D--U--D-"   ↔   ["D-D--U--", "D--U--D-"]
 *
 * 片方が休みだけでも通す (2小節パターンの裏返しとしてありうる)。
 * 1周のどこでも鳴らないときだけ断る。
 */
function readStrum(value: unknown, beatsPerBar: number, where: string): StrumResult {
  const bad = (error: string): StrumResult => ({ ok: false, error });
  if (value == null) return { ok: true, strum: null };
  const list: unknown[] = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (const item of list) {
    if (typeof item !== 'string')
      return bad(`${where} は "D-DU-UDU" のような文字列か、その配列にしてください。`);
    for (const part of item.split('|')) {
      const s = part
        .replace(/\s+/g, '')
        .replace(/↓/g, 'D')
        .replace(/↑/g, 'U')
        .replace(/[dD]/g, 'D')
        .replace(/[uU]/g, 'U')
        .replace(/[xX]/g, 'x')
        .replace(/[._]/g, '-');
      if (!s) continue;
      if (!/^[DUx-]+$/.test(s))
        return bad(`${where}: 使えるのは D (ダウン)、U (アップ)、x (ミュート)、- (鳴らさない) です。`);
      if ((beatsPerBar * GRID_DIV * UNIT) % s.length !== 0)
        return bad(`${where}: ${s.length}文字だと${beatsPerBar}拍を割り切れません。${divisors(beatsPerBar)} 文字のどれかにしてください。`);
      out.push(s);
    }
  }
  if (!out.length) return { ok: true, strum: null };
  if (!out.some((s) => s.split('').some((c) => c !== '-'))) return bad(`${where}: 1回も鳴らしません。`);
  return { ok: true, strum: out };
}

/** その拍子で使える文字数 (16分と、その3連符まで) */
function divisors(beatsPerBar: number): string {
  const n = beatsPerBar * GRID_DIV * UNIT;
  const out: number[] = [];
  for (let i = 1; i <= n; i++) if (n % i === 0) out.push(i);
  return out.join(' / ');
}

/** 主旋律の小節。書いてあれば bars と同じ数だけ要る */
function readMelody(obj: Record<string, unknown>, bars: number): string[] | null | string {
  if (obj.melody == null) return null;
  const melody = flattenBars(obj.melody, 'melody');
  if (typeof melody === 'string') return melody;
  if (melody.length !== bars)
    return `melody は bars と同じ ${bars} 小節ぶん書いてください (いま ${melody.length} 小節)。休みの小節は "-:16" のように書きます。`;
  return melody;
}

const BOTH_STRUM_TAB = 'strum と tab は同じセクションに書けません。1弦ずつ弾くところは tab だけにしてください。';

/** TAB 譜の小節。書いてあれば bars と同じ数だけ要る */
function readTab(obj: Record<string, unknown>, bars: number): string[] | null | string {
  if (obj.tab == null) return null;
  const tab = flattenBars(obj.tab, 'tab');
  if (typeof tab === 'string') return tab;
  if (tab.length !== bars)
    return `tab は bars と同じ ${bars} 小節ぶん書いてください (いま ${tab.length} 小節)。休みの小節は "-:16" のように書きます。`;
  return tab;
}

const BAD_SWING = 'swing は true か false にしてください。';

/** シャッフル。8分の裏 (拍の半分) を3連符の3つ目へ寄せる。拍の頭は動かさない */
function swingBeat(b: number): number {
  const i = Math.floor(b + 1e-9);
  const f = b - i;
  return i + (f < 0.5 ? (f * 4) / 3 : 2 / 3 + ((f - 0.5) * 2) / 3);
}

/** 長さを UNIT 単位で読む。"4" は16分4つ、"2t" は3連符の8分。読めなければ null */
function readLen(len: string): number | null {
  const m = /^(\d+)(t?)$/.exec(len);
  if (!m || Number(m[1]) < 1) return null;
  return m[2] ? Number(m[1]) * 2 : Number(m[1]) * UNIT;
}

const BAD_LEN = 'の長さは 1 以上の整数 (16分音符の数) にしてください。3連符は "2t" のように t を付けます。';

/** 1小節の長さの合計がちょうどでないときの文言。足りない・余るぶんを16分音符で言う */
function lenError(units: number, beatsPerBar: number): string | null {
  const want = beatsPerBar * GRID_DIV * UNIT;
  if (units === want) return null;
  const n = units / UNIT;
  return `長さの合計が16分音符 ${Number.isInteger(n) ? n : n.toFixed(2)} 個です。1小節は ${want / UNIT} 個です。`;
}

const isSlur = (p: Pick): boolean => p.tech === 'hammer' || p.tech === 'pull' || p.tech === 'slide';

/**
 * ハンマリング・プリング・スライドの移る元を埋め、弦ごとの鳴っている音を進める。
 * 移る元が無い・向きが合わないときは、その文言を返す
 */
function slur(picks: Pick[], ringing: (number | null)[]): string | null {
  for (const p of picks) {
    if (isSlur(p)) {
      const prev = ringing[p.str];
      const name = p.tech === 'hammer' ? 'ハンマリング' : p.tech === 'pull' ? 'プリング' : 'スライド';
      if (prev == null) return `${4 - p.str}弦の${name}の前に、その弦で鳴っている音がありません。先にその弦を弾いてください。`;
      if (p.tech === 'hammer' && p.fret <= prev) return `ハンマリングは前の音 (${prev}フレット) より高いフレットへ移ります。`;
      if (p.tech === 'pull' && p.fret >= prev) return `プリングは前の音 (${prev}フレット) より低いフレットへ移ります。`;
      if (p.tech === 'slide' && p.fret === prev) return `スライドが前の音と同じ ${prev}フレットです。`;
      p.from = prev;
    }
    ringing[p.str] = p.tech === 'dead' || p.tech === 'harmonic' ? null : (p.bendTo ?? p.fret);
  }
  return null;
}

type TabToken =
  | { kind: 'rest' | 'tie'; beats: number }
  | { kind: 'stroke'; dir: Stroke; beats: number }
  | { kind: 'picks'; picks: Pick[]; beats: number };

/** TAB 譜の1音ぶんを読む */
function readPick(part: string, token: string): Pick | string {
  const m = TAB_PICK.exec(part);
  if (!m) return `「${token}」が読めません。${TAB_FORMS} です。`;
  const str = 4 - Number(m[1]);
  if (m[2]) return { str, fret: 0, tech: 'dead' };
  if (m[3]) {
    const fret = Number(m[3]);
    if (HARMONIC[fret] == null) return `「${token}」: ハーモニクスは ${Object.keys(HARMONIC).join(' / ')} フレットで鳴らします。`;
    return { str, fret, tech: 'harmonic' };
  }
  const fret = Number(m[5] ?? m[6]);
  if (fret > MAX_FRET) return `「${token}」: フレットは 0〜${MAX_FRET} にしてください。`;
  if (m[4]) return { str, fret, tech: SLUR[m[4]] };
  if (m[7]) {
    const bendTo = Number(m[7]);
    if (bendTo <= fret || bendTo - fret > MAX_BEND)
      return `「${token}」: ベンドは元のフレットより 1〜${MAX_BEND} フレット高い音まで上げます。`;
    return { str, fret, tech: 'bend', bendTo };
  }
  return m[8] ? { str, fret, tech: 'vibrato' } : { str, fret };
}

/** TAB 譜の1小節を読む。長さの合計が、ちょうど1小節にならないと断る */
function readTabBar(bar: string, beatsPerBar: number): TabToken[] | string {
  const out: TabToken[] = [];
  let units = 0;
  for (const token of bar.split(/\s+/).filter(Boolean)) {
    const [body, len = '1'] = token.split(':');
    const u = readLen(len);
    if (u == null) return `「${token}」${BAD_LEN}`;
    units += u;
    const beats = u / (GRID_DIV * UNIT);
    if (body === MELODY_REST || body === MELODY_TIE) {
      out.push({ kind: body === MELODY_REST ? 'rest' : 'tie', beats });
      continue;
    }
    if (TAB_STROKE[body]) {
      out.push({ kind: 'stroke', dir: TAB_STROKE[body], beats });
      continue;
    }
    const picks: Pick[] = [];
    for (const part of body.split('+')) {
      const p = readPick(part, token);
      if (typeof p === 'string') return p;
      if (picks.some((q) => q.str === p.str)) return `「${token}」: 同じ弦を2回書いています。`;
      picks.push(p);
    }
    out.push({ kind: 'picks', picks, beats });
  }
  return lenError(units, beatsPerBar) ?? out;
}

type MelodyToken = { midi: number | typeof MELODY_REST | typeof MELODY_TIE; beats: number };

/** 主旋律の1小節を読む。長さの合計が、ちょうど1小節にならないと断る */
function readMelodyBar(bar: string, beatsPerBar: number): MelodyToken[] | string {
  const out: MelodyToken[] = [];
  let units = 0;
  for (const token of bar.split(/\s+/).filter(Boolean)) {
    const [name, len = '1'] = token.split(':');
    const u = readLen(len);
    if (u == null) return `「${token}」${BAD_LEN}`;
    units += u;
    const beats = u / (GRID_DIV * UNIT);
    if (name === MELODY_REST || name === MELODY_TIE) {
      out.push({ midi: name, beats });
      continue;
    }
    const m = NOTE_NAME.exec(name);
    if (!m) return `「${token}」が読めません。音名は "C5" "F#4" "Bb4"、休みは "-"、伸ばすのは "~" です。`;
    const midi = (Number(m[3]) + 1) * 12 + PITCH_CLASS[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
    out.push({ midi, beats });
  }
  return lenError(units, beatsPerBar) ?? out;
}

/** 小節は配列でも1本の文字列でもよく、どちらも「|」で区切れる */
function flattenBars(value: unknown, key = 'bars'): string[] | string {
  const list = Array.isArray(value) ? value : [value];
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const v = list[i];
    if (typeof v !== 'string') return `${key} の ${i + 1} 番目が文字列ではありません。`;
    for (const bar of v.split('|')) {
      const t = bar.trim();
      if (t) out.push(t);
    }
  }
  return out;
}

function intField(value: unknown, fallback: number, lo: number, hi: number): number | null {
  if (value == null) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < lo || value > hi) return null;
  return value;
}
