/** コードの押さえ方。PoC (docs/legacy-poc.html) の CHORDS をそのまま移したもの */

export const NOTE = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** 開放弦の MIDI ノート番号。G4 C4 E4 A4 (4弦 → 1弦)、High-G 前提 */
export const OPEN = [67, 60, 64, 69] as const;

export const STRING_NAME = ['4弦', '3弦', '2弦', '1弦'] as const;

/** ハーモニクスを鳴らせるフレットと、開放弦から何半音上が鳴るか */
export const HARMONIC: Record<number, number> = { 5: 24, 7: 19, 12: 12, 19: 19, 24: 24 };

/** フレット番号は 4弦→1弦 (G C E A) の順 */
export const CHORDS: Record<string, [number, number, number, number]> = {
  C: [0, 0, 0, 3],
  Am: [2, 0, 0, 0],
  F: [2, 0, 1, 0],
  G: [0, 2, 3, 2],
  G7: [0, 2, 1, 2],
  D: [2, 2, 2, 0],
  Dsus2: [2, 2, 0, 0],
  D7: [2, 2, 2, 3],
  Dm: [2, 2, 1, 0],
  Em: [0, 4, 3, 2],
  A: [2, 1, 0, 0],
  A7: [0, 1, 0, 0],
  E7: [1, 2, 0, 2],
  C7: [0, 0, 0, 1],
  Bb: [3, 2, 1, 1],
  Am7: [0, 0, 0, 0],
  Fmaj7: [5, 5, 0, 0],
  G6: [0, 2, 0, 2],
  Dm7: [2, 2, 1, 3],
  Cmaj7: [0, 0, 0, 2],
};

export const LIB: string[] = Object.keys(CHORDS);

/** そのコードを押さえたときに各弦が出す実音 (MIDI ノート番号)。4弦 → 1弦。知らないコードは空 */
export function chordMidi(chord: string): number[] {
  const frets = CHORDS[chord];
  return frets ? frets.map((f, i) => OPEN[i] + f) : [];
}

export const PRESETS: string[][] = [
  ['C', 'Am', 'F', 'G7'],
  ['C', 'F'],
  ['D', 'G'],
  ['D', 'Dsus2'],
  ['G', 'D', 'Em', 'C'],
  ['F', 'Bb'],
  ['A7', 'D', 'G'],
  ['Am', 'Dm', 'E7'],
];
