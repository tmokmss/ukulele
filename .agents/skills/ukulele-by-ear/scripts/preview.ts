// Run from the ukulele project with its own vite-node and score parser.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseScore, scoreTimeline } from '/src/core/score';
import { OPEN, CHORDS } from '/src/core/chords';
import { freqOf, pluckSamples } from '/src/audio/pluck';

const [file, dir] = process.argv.slice(2);
if (!file || !dir) throw Error('Usage: preview.ts songs/file.json OUTPUT_DIR');
const parsed = parseScore(readFileSync(file, 'utf8'));
if (!parsed.ok) throw Error(parsed.error);
const { score } = parsed;
if (!score.bpm || !score.notes.length) throw Error('Preview requires bpm and melody');
const tl = scoreTimeline(score);
mkdirSync(dir, { recursive: true });
writeFileSync(
  join(dir, 'notes.json'),
  JSON.stringify({
    bpm: score.bpm,
    meter: score.beatsPerBar,
    notes: tl.notes,
  }),
);

const rate = 48000;
const q = 60 / score.bpm;
const mix = new Float32Array(Math.ceil((tl.cycleBeats * q + 0.3) * rate));
function save(name: string) {
  let peak = 0;
  for (const v of mix) peak = Math.max(peak, Math.abs(v));
  const r = spawnSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'f32le',
      '-ar',
      String(rate),
      '-ac',
      '1',
      '-i',
      '-',
      '-af',
      'volume=' + 0.84 / Math.max(peak, 0.01),
      '-b:a',
      '160k',
      join(dir, name + '.mp3'),
    ],
    { input: Buffer.from(mix.buffer) },
  );
  if (r.error || r.status !== 0) throw r.error || Error(r.stderr.toString());
}
for (const { beat, beats, midi } of tl.notes) {
  const start = Math.round(beat * q * rate);
  const len = Math.round(Math.max(0.05, beats * q * 0.9) * rate);
  const step = freqOf(midi) / rate;
  for (let i = 0; i < len; i++) {
    const triangle = 4 * Math.abs(((i * step + 0.25) % 1) - 0.5) - 1;
    mix[start + i] += 0.22 * triangle * Math.min(1, i / (rate * 0.01), (len - i) / (rate * 0.03));
  }
}
save('melody');
const cache = new Map<number, Float32Array>();
let slot = 0;
const hits = tl.hits.length ? tl.hits : tl.starts.map((beat) => ({ beat, dir: 'D' }));
for (const { beat, dir } of hits) {
  while (slot + 1 < tl.starts.length && tl.starts[slot + 1] <= beat) slot++;
  if (dir === 'x') continue;
  const frets = CHORDS[tl.slots[slot].chord];
  const up = dir === 'U';
  for (let k = 0; k < 4; k++) {
    const string = up ? 3 - k : k;
    const midi = OPEN[string] + frets[string];
    if (!cache.has(midi)) cache.set(midi, pluckSamples(rate, midi));
    const wave = cache.get(midi)!;
    const start = Math.round(rate * (beat * q + k * (up ? 0.01 : 0.013)));
    const gain = (beat % score.beatsPerBar === 0 ? 0.15 : 0.105) * (up ? 0.55 + 0.15 * k : 1);
    for (let i = 0; i < wave.length && start + i < mix.length; i++)
      mix[start + i] += gain * wave[i];
  }
}
save('mix');
console.log(score.title, tl.notes.length, 'notes, seconds per cycle', tl.cycleBeats * q);
