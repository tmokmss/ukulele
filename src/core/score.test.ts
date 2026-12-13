/**
 * 楽譜の JSON は人が手で書く。
 * 読めたときは「拍の上に並んだコード」に、読めないときは直せる文言になることを見る。
 */
import { describe, expect, it } from 'vitest';
import { parseScore, scoreTimeline } from './score';
import { SONG_ERRORS, SONGS } from './songs';

/** 読めた前提で中身を取り出す */
function ok(text: string) {
  const r = parseScore(text);
  if (!r.ok) throw new Error(`読めるはずが読めなかった: ${r.error}`);
  return r.score;
}

/** 3連符の位置は割り切れないので、小数の誤差を許して比べる */
function near(got: number[], want: number[]): void {
  expect(got).toHaveLength(want.length);
  got.forEach((v, i) => expect(v).toBeCloseTo(want[i], 9));
}

function ng(text: string): string {
  const r = parseScore(text);
  if (r.ok) throw new Error('読めないはずが読めてしまった');
  return r.error;
}

describe('小節をコードに割る', () => {
  it('1小節に1つなら、その小節ぜんぶ', () => {
    expect(ok('{"bars":["C","F"]}').slots).toEqual([
      { chord: 'C', beats: 4 },
      { chord: 'F', beats: 4 },
    ]);
  });

  it('小節に並べたぶんだけ等分する', () => {
    expect(ok('{"bars":["G7 C"]}').slots).toEqual([
      { chord: 'G7', beats: 2 },
      { chord: 'C', beats: 2 },
    ]);
    expect(ok('{"bars":["C Am F G7"]}').slots.map((s) => s.beats)).toEqual([1, 1, 1, 1]);
  });

  it('拍子は beatsPerBar で変わる', () => {
    expect(ok('{"beatsPerBar":3,"bars":["C","F Am Dm"]}')).toMatchObject({
      beatsPerBar: 3,
      slots: [
        { chord: 'C', beats: 3 },
        { chord: 'F', beats: 1 },
        { chord: 'Am', beats: 1 },
        { chord: 'Dm', beats: 1 },
      ],
    });
  });

  it('等分できない切り替えは "." で作る (3拍子の3拍目でチェンジ)', () => {
    expect(ok('{"beatsPerBar":3,"bars":["C . Am"]}').slots).toEqual([
      { chord: 'C', beats: 2 },
      { chord: 'Am', beats: 1 },
    ]);
  });

  it('等分できない並べ方は、何小節目か言って断る', () => {
    expect(ng('{"bars":["C","C F G7"]}')).toContain('2小節目');
  });
});

describe('コードを伸ばす', () => {
  it('"." は前のコードをそのぶん伸ばす', () => {
    expect(ok('{"bars":["C","."]}').slots).toEqual([{ chord: 'C', beats: 8 }]);
    expect(ok('{"bars":["C .","F"]}').slots).toEqual([
      { chord: 'C', beats: 4 },
      { chord: 'F', beats: 4 },
    ]);
  });

  it('"-" と "%" も同じ', () => {
    expect(ok('{"bars":["C","-","%"]}').slots).toEqual([{ chord: 'C', beats: 12 }]);
  });

  it('伸ばす元がないと断る', () => {
    expect(ng('{"bars":[".","C"]}')).toContain('1小節目');
  });
});

describe('小節の書き方', () => {
  it('| で区切って1行に書ける', () => {
    expect(ok('{"bars":"C | F | G7 C"}').bars).toBe(3);
    expect(ok('{"bars":["C | F","G7"]}').slots.map((s) => s.chord)).toEqual(['C', 'F', 'G7']);
  });

  it('余った | や空の小節は落とす', () => {
    expect(ok('{"bars":["C | F |"]}').bars).toBe(2);
  });

  it('配列だけでも楽譜になる', () => {
    expect(ok('["C","F"]')).toMatchObject({ bars: 2, beatsPerBar: 4, repeat: 1, title: '名前のない楽譜' });
  });
});

describe('曲の情報', () => {
  it('題名・テンポ・回数・使うコードを持つ', () => {
    expect(ok('{"title":" 練習曲 ","bpm":92.4,"repeat":3,"bars":["C","F","C"]}')).toMatchObject({
      title: '練習曲',
      bpm: 92,
      repeat: 3,
      bars: 3,
      chords: ['C', 'F'],
    });
  });

  it('省略したぶんは既定値、bpm は「指定なし」', () => {
    expect(ok('{"bars":["C"]}')).toMatchObject({ bpm: null, beatsPerBar: 4, repeat: 1 });
  });

  it('keywords は文字列1つでも配列でもいい', () => {
    expect(ok('{"keywords":"zousan","bars":["C"]}').keywords).toEqual(['zousan']);
    expect(ok('{"keywords":[" zousan ","","Elephant"],"bars":["C"]}').keywords).toEqual(['zousan', 'Elephant']);
    expect(ok('{"bars":["C"]}').keywords).toEqual([]);
    expect(ng('{"keywords":[1],"bars":["C"]}')).toContain('keywords');
  });

  it('範囲の外の値は断る', () => {
    expect(ng('{"bpm":500,"bars":["C"]}')).toContain('bpm');
    expect(ng('{"repeat":0,"bars":["C"]}')).toContain('repeat');
    expect(ng('{"beatsPerBar":0,"bars":["C"]}')).toContain('beatsPerBar');
  });
});

describe('読めないもの', () => {
  it('JSON になっていない', () => {
    expect(ng('{"bars":')).toContain('JSON');
  });

  it('bars がない', () => {
    expect(ng('{"title":"曲"}')).toContain('bars');
  });

  it('知らないコードは、まとめて名前を出す', () => {
    const e = ng('{"bars":["C","Bm","F#m"]}');
    expect(e).toContain('Bm');
    expect(e).toContain('F#m');
  });
});

describe('タイムラインに乗せる', () => {
  it('回数ぶんで終わる', () => {
    const tl = scoreTimeline(ok('{"repeat":2,"bars":["C","F"]}'));
    expect(tl.cycleBeats).toBe(8);
    expect(tl.cycles).toBe(2);
    expect(tl.barBeats).toBe(4);
  });

});

/**
 * 楽譜はリポジトリで管理する。壊れたものが混ざるとアプリの一覧から消えるので、
 * ここで全部通しておく (画面に貼って気づくのでは遅い)
 */
describe('songs/ に入っている楽譜', () => {
  it('全部読める', () => {
    // 落ちたらエラー文がそのまま出る
    expect(SONG_ERRORS.map((e) => `songs/${e.id}.json: ${e.error}`)).toEqual([]);
    expect(SONGS.length).toBeGreaterThan(0);
  });

  it('曲名と小節と打点がそろっている', () => {
    for (const { id, score } of SONGS) {
      expect(`${id}: ${score.title}`).not.toContain('名前のない楽譜');
      expect(score.bars).toBeGreaterThan(0);
      expect(scoreTimeline(score).cycleBeats).toBeGreaterThan(0);
    }
  });
});

describe('ストローク', () => {
  it('文字数がその小節の分割数になる', () => {
    // 8文字 = 8分。"-" は鳴らさない
    expect(ok('{"strum":"D-DU-UDU","bars":["C"]}').hits).toEqual([
      { beat: 0, dir: 'D' },
      { beat: 1, dir: 'D' },
      { beat: 1.5, dir: 'U' },
      { beat: 2.5, dir: 'U' },
      { beat: 3, dir: 'D' },
      { beat: 3.5, dir: 'U' },
    ]);
  });

  it('4文字なら4分、16文字なら16分', () => {
    expect(ok('{"strum":"DDDD","bars":["C"]}').hits.map((h) => h.beat)).toEqual([0, 1, 2, 3]);
    expect(ok('{"strum":"DUDUDUDUDUDUDUDU","bars":["C"]}').hits.length).toBe(16);
  });

  it('小節ごとに同じパターンが並ぶ', () => {
    expect(ok('{"strum":"D-D-","bars":["C","F"]}').hits.map((h) => h.beat)).toEqual([0, 2, 4, 6]);
  });

  it('ミュートと矢印も読む', () => {
    expect(ok('{"strum":"D x ↓ ↑","bars":["C"]}').hits.map((h) => h.dir)).toEqual(['D', 'x', 'D', 'U']);
  });

  it('割り切れない文字数は、使える数を教えて断る', () => {
    const e = ng('{"strum":"DDDDD","bars":["C"]}');
    expect(e).toContain('5文字');
    expect(e).toContain('4拍');
  });

  it('知らない記号と、1回も鳴らさないパターンは断る', () => {
    expect(ng('{"strum":"DZDZ","bars":["C"]}')).toContain('D (ダウン)');
    expect(ng('{"strum":"----","bars":["C"]}')).toContain('1回も鳴らしません');
  });

  it('指定がなければ打点は空 (コードの切れ目だけ見る)', () => {
    expect(ok('{"bars":["C"]}').hits).toEqual([]);
  });
});

describe('2小節で1周するストローク (ボサノバなど)', () => {
  it('「|」で区切ると、小節ごとに順番に当たる', () => {
    // 1小節目は頭、2小節目は2拍目
    expect(ok('{"strum":"D--- | -D--","bars":["C","F"]}').hits.map((h) => h.beat)).toEqual([0, 5]);
  });

  it('配列でも同じように書ける', () => {
    expect(ok('{"strum":["D---","-D--"],"bars":["C","F"]}').hits.map((h) => h.beat)).toEqual([0, 5]);
  });

  it('小節ごとに細かさを変えられる', () => {
    // 1小節目は4分、2小節目は8分
    expect(ok('{"strum":"DDDD | D-D-D-D-","bars":["C","F"]}').hits.map((h) => h.beat)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7,
    ]);
  });

  it('繰り返しのたびに先頭へ戻る (奇数小節でも周期がずれない)', () => {
    const s = ok('{"strum":"D--- | -D--","sections":[{"repeat":2,"bars":["C"]}]}');
    // 2周目も1小節目なので、また "D---" が当たる
    expect(s.hits.map((h) => h.beat)).toEqual([0, 4]);
  });

  it('片方の小節が休みだけでもいい', () => {
    expect(ok('{"strum":"D-D- | ----","bars":["C","F"]}').hits.map((h) => h.beat)).toEqual([0, 2]);
  });

  it('1周まるごと鳴らさないときだけ断る', () => {
    expect(ng('{"strum":"---- | ----","bars":["C","F"]}')).toContain('1回も鳴らしません');
  });

  it('画面には「|」でつないだ形で出す', () => {
    expect(ok('{"strum":"D--- | -D--","bars":["C","F"]}').strum).toBe('D--- | -D--');
  });

  it('割り切れない小節があれば、そこで断る', () => {
    expect(ng('{"strum":"DDDD | DDDDD","bars":["C","F"]}')).toContain('5文字');
  });
});

describe('セクション', () => {
  it('繰り返しを展開して並べる', () => {
    const s = ok('{"sections":[{"name":"A","repeat":2,"bars":["C","F"]},{"name":"B","bars":["G7"]}]}');
    expect(s.bars).toBe(5);
    expect(s.slots.map((x) => x.chord)).toEqual(['C', 'F', 'C', 'F', 'G7']);
    expect(s.sections).toEqual([
      { name: 'A', bars: 2, repeat: 2 },
      { name: 'B', bars: 1, repeat: 1 },
    ]);
  });

  it('ストロークはセクションごとに変えられる', () => {
    const s = ok('{"strum":"D-D-","sections":[{"bars":["C"]},{"strum":"DUDU","bars":["F"]}]}');
    expect(s.hits.map((h) => h.beat)).toEqual([0, 2, 4, 5, 6, 7]);
    // 混ざっているので「1つのパターン」としては出さない
    expect(s.strum).toBeNull();
  });

  it('小節をまたいでコードを伸ばせる', () => {
    const s = ok('{"sections":[{"bars":["C","."]},{"bars":["F"]}]}');
    expect(s.slots).toEqual([
      { chord: 'C', beats: 8 },
      { chord: 'F', beats: 4 },
    ]);
  });

  it('セクションの間違いは名前で示す', () => {
    expect(ng('{"sections":[{"name":"サビ","bars":["C"],"repeat":0}]}')).toContain('サビ');
    expect(ng('{"sections":[{"name":"A"}]}')).toContain('bars がありません');
  });
});

describe('主旋律', () => {
  it('「音名:16分音符の数」を拍の上に並べる', () => {
    const s = ok('{"bars":["C"],"melody":["C4:4 E4:2 -:2 G4:8"]}');
    expect(s.notes).toEqual([
      { beat: 0, beats: 1, midi: 60 },
      { beat: 1, beats: 0.5, midi: 64 },
      { beat: 2, beats: 2, midi: 67 },
    ]);
  });

  it('長さを省くと16分、# と b も読む', () => {
    expect(ok('{"bars":["C"],"melody":["F#4 Bb3 -:14"]}').notes).toEqual([
      { beat: 0, beats: 0.25, midi: 66 },
      { beat: 0.25, beats: 0.25, midi: 58 },
    ]);
  });

  it('"~" は小節をまたいで前の音を伸ばし、休みを挟むと伸ばせない', () => {
    expect(ok('{"bars":["C","F"],"melody":["A4:16","~:8 -:8"]}').notes).toEqual([{ beat: 0, beats: 6, midi: 69 }]);
    expect(ng('{"bars":["C","F"],"melody":["A4:8 -:8","~:16"]}')).toContain('伸ばす元の音がありません');
  });

  it('セクションの繰り返しにもついていく', () => {
    const s = ok('{"sections":[{"repeat":2,"bars":["C"],"melody":["C5:16"]},{"bars":["F"]}]}');
    expect(s.notes.map((n) => n.beat)).toEqual([0, 4]);
    expect(scoreTimeline(s).notes).toEqual(s.notes);
  });

  it('書かなければ空', () => {
    expect(ok('{"bars":["C"]}').notes).toEqual([]);
  });

  it('小節の数や長さが合わないと、どこが違うか言って断る', () => {
    expect(ng('{"bars":["C","F"],"melody":["C4:16"]}')).toContain('2 小節ぶん');
    expect(ng('{"sections":[{"name":"サビ","bars":["C"],"melody":["C4:12"]}]}')).toMatch(/サビ 1小節目.*12 個/);
    expect(ng('{"bars":["C"],"melody":["H4:16"]}')).toContain('「H4:16」が読めません');
  });
});

describe('TAB 譜', () => {
  it('「弦/フレット:16分音符の数」を打点にする。4弦が str 0、1弦が str 3', () => {
    expect(ok('{"bars":["C"],"tab":["1/3:4 2/0:4 -:4 4/0:4"]}').hits).toEqual([
      { beat: 0, dir: 'P', picks: [{ str: 3, fret: 3 }] },
      { beat: 1, dir: 'P', picks: [{ str: 2, fret: 0 }] },
      { beat: 3, dir: 'P', picks: [{ str: 0, fret: 0 }] },
    ]);
  });

  it('"+" でつなぐと同時に鳴らす', () => {
    expect(ok('{"bars":["C"],"tab":["4/0+3/0:16"]}').hits[0].picks).toEqual([
      { str: 0, fret: 0 },
      { str: 1, fret: 0 },
    ]);
  });

  it('tab のあるセクションには全体の strum を当てない', () => {
    const s = ok('{"strum":"DDDD","sections":[{"bars":["C"],"tab":["1/0:16"]},{"bars":["F"]}]}');
    expect(s.hits.map((h) => [h.beat, h.dir])).toEqual([
      [0, 'P'],
      [4, 'D'],
      [5, 'D'],
      [6, 'D'],
      [7, 'D'],
    ]);
  });

  it('同じセクションに strum と tab は書けない', () => {
    expect(ng('{"sections":[{"bars":["C"],"strum":"DDDD","tab":["1/0:16"]}]}')).toContain('strum と tab');
    expect(ng('{"bars":["C"],"strum":"DDDD","tab":["1/0:16"]}')).toContain('strum と tab');
  });

  it('書けないものは、何が悪いかを返す', () => {
    expect(ng('{"bars":["C"],"tab":["5/0:16"]}')).toContain('読めません');
    expect(ng('{"bars":["C"],"tab":["1/16:16"]}')).toContain('0〜15');
    expect(ng('{"bars":["C"],"tab":["1/0+1/3:16"]}')).toContain('同じ弦');
    expect(ng('{"bars":["C"],"tab":["1/0:8"]}')).toContain('16分音符 8 個');
    expect(ng('{"bars":["C","F"],"tab":["1/0:16"]}')).toContain('2 小節ぶん');
  });
});

describe('TAB 譜の技法とリズム', () => {
  it('ハンマリング・プリング・スライドは採点の打点に入れず、移る元のフレットを持つ', () => {
    const s = ok('{"bars":["C"],"tab":["1/3:4 1/h5:4 1/p3:4 1/s7:4"]}');
    expect(s.hits).toEqual([{ beat: 0, dir: 'P', picks: [{ str: 3, fret: 3 }] }]);
    expect(s.legato.map((h) => h.picks![0])).toEqual([
      { str: 3, fret: 5, tech: 'hammer', from: 3 },
      { str: 3, fret: 3, tech: 'pull', from: 5 },
      { str: 3, fret: 7, tech: 'slide', from: 3 },
    ]);
  });

  it('ベンド・ビブラート・ハーモニクス・ブラッシングは弾く音として数える', () => {
    const s = ok('{"bars":["C"],"tab":["2/5b7:4 1/3v:4 1/<12>:4 1/x:4"]}');
    expect(s.hits.map((h) => h.picks![0])).toEqual([
      { str: 2, fret: 5, tech: 'bend', bendTo: 7 },
      { str: 3, fret: 3, tech: 'vibrato' },
      { str: 3, fret: 12, tech: 'harmonic' },
      { str: 3, fret: 0, tech: 'dead' },
    ]);
  });

  it('小節の中のストロークはそのコードを鳴らし、その押さえ方からハンマリングできる', () => {
    // Dsus2 から D: 2弦の0フレットから2フレットへ
    const s = ok('{"bars":["Dsus2"],"tab":["D:4 2/h2:4 U:4 -:4"]}');
    expect(s.hits.map((h) => [h.beat, h.dir])).toEqual([
      [0, 'D'],
      [2, 'U'],
    ]);
    expect(s.legato).toEqual([
      { beat: 1, dir: 'P', picks: [{ str: 2, fret: 2, tech: 'hammer', from: 0 }] },
      { beat: 3, dir: 'P', picks: [] },
    ]);
  });

  it('"~" は伸ばすだけで、打点も休みも作らない', () => {
    const s = ok('{"bars":["C"],"tab":["1/0:4 ~:12"]}');
    expect(s.hits).toHaveLength(1);
    expect(s.legato).toEqual([]);
  });

  it('長さに t を付けると3連符になる', () => {
    const s = ok('{"bars":["C"],"tab":["4/0:2t 3/0:2t 2/0:2t -:12"]}');
    expect(s.hits.map((h) => h.beat)).toEqual([0, 1 / 3, 2 / 3]);
    expect(ok('{"bars":["C"],"melody":["C4:4t C4:4t C4:4t -:8"]}').notes.map((n) => n.beat)).toEqual([0, 2 / 3, 4 / 3]);
  });

  it('ストロークも3連符の文字数で書ける', () => {
    near(ok('{"bars":["C"],"strum":"D-UD-UD-UD-U"}').hits.map((h) => h.beat), [0, 2 / 3, 1, 5 / 3, 2, 8 / 3, 3, 11 / 3]);
  });

  it('swing で8分の裏が3連符の3つ目へ寄る。セクションごとに変えられる', () => {
    const s = ok('{"swing":true,"strum":"D-DU-UDU","sections":[{"bars":["C"]},{"bars":["F"],"swing":false}]}');
    near(s.hits.slice(0, 6).map((h) => h.beat), [0, 1, 1 + 2 / 3, 2 + 2 / 3, 3, 3 + 2 / 3]);
    expect(s.hits.slice(6).map((h) => h.beat)).toEqual([4, 5, 5.5, 6.5, 7, 7.5]);
    const notes = ok('{"swing":true,"bars":["C"],"melody":["C4:2 D4:2 -:12"]}').notes;
    near(notes.flatMap((n) => [n.beat, n.beats]), [0, 2 / 3, 2 / 3, 1 / 3]);
  });

  it('移る元が無い・向きが違う技法は、直し方を返す', () => {
    expect(ng('{"bars":["C"],"tab":["1/h5:16"]}')).toContain('鳴っている音がありません');
    expect(ng('{"bars":["C"],"tab":["1/5:8 1/h3:8"]}')).toContain('高いフレットへ');
    expect(ng('{"bars":["C"],"tab":["1/3:8 1/p5:8"]}')).toContain('低いフレットへ');
    expect(ng('{"bars":["C"],"tab":["1/3:8 -:4 1/h5:4"]}')).toContain('鳴っている音がありません');
    expect(ng('{"bars":["C"],"tab":["2/5b9:16"]}')).toContain('1〜3 フレット');
    expect(ng('{"bars":["C"],"tab":["1/<3>:16"]}')).toContain('ハーモニクス');
    expect(ng('{"bars":["C"],"tab":["1/3:2x"]}')).toContain('3連符');
    expect(ng('{"bars":["C"],"swing":"yes"}')).toContain('swing');
  });
});

describe('細かい位置', () => {
  it('4拍を8つに割れる (3拍半で次のコードに食い込む)', () => {
    // C - - - - F - -  →  C が5つぶん (2.5拍)、F が3つぶん (1.5拍)
    expect(ok('{"bars":["C - - - - F - -"]}').slots).toEqual([
      { chord: 'C', beats: 2.5 },
      { chord: 'F', beats: 1.5 },
    ]);
  });

  it('16分まで。それより細かいと断る', () => {
    expect(ok('{"bars":["C . . . . . . . . . . . . . . ."]}').slots[0].beats).toBe(4);
    expect(ng('{"bars":["C . . . . . . . . . . . . . . . ."]}')).toContain('割れません');
  });
});

describe('エラーは全部まとめて返す', () => {
  it('小節ごとの間違いを並べる', () => {
    const e = ng('{"bars":["C F G7","Bm","C F G7 Am Dm"]}');
    expect(e).toContain('1小節目');
    expect(e).toContain('3小節目');
    expect(e).toContain('Bm');
  });
});
