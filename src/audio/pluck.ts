/**
 * お手本の音。
 *
 * Karplus-Strong (ノイズを弦の長さぶん遅らせながら平均していく) で弾いた弦の音を作り、
 * AudioBuffer に焼いて使い回す。音ごとに1回焼けば、あとは鳴らすだけなので、
 * 速い曲で毎拍4本ぶん鳴らしても間に合う。
 *
 * 鳴らす時刻は AudioContext.currentTime 基準で、engine.ts のクリックと同じ土俵に置く。
 */
import { HARMONIC, OPEN } from '../core/chords';
import type { Pick, Stroke } from '../core/timeline';

/** 焼く長さ。これより長く伸びる音は作らない */
const LEN_SEC = 2.0;
/** -60dB まで落ちるまでの秒数。ウクレレは短めに切れる */
const DECAY_SEC = 1.6;
/** 弦をなでる間隔。ダウンはゆっくり、アップは少し速い */
const SPREAD_DOWN = 0.013;
const SPREAD_UP = 0.010;

export function freqOf(midi: number): number {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

/** 同じ音は毎回同じ波形にする。鳴るたびに音色が変わらないように */
function lcg(seed: number): () => number {
  let s = (seed * 1103515245 + 12345) >>> 0;
  return () => {
    s = (s * 1103515245 + 12345) >>> 0;
    return s / 4294967296;
  };
}

/**
 * 弾いた弦1音ぶんの波形を作る。
 *
 * Karplus-Strong は「最初に入れた波が、遅延ループを回りながら高い倍音から削れていく」形で、
 * 倍音の強さは最初に入れた波でほぼ決まる。ここをノイズにすると倍音の山が音ごとにばらつき、
 * 基音が第3倍音より弱くなることがある (耳では成立するが、ピッチ検出は基音を見失う)。
 * なので 1/h で減る倍音を積んだ波を入れて、基音がいちばん強い状態から始める。
 *
 * 遅延ループは 1周ごとに damp 倍になる。そのままだと高い音ほど早く消えるので、
 * 1秒あたり f 周することから逆算して、どの高さでも DECAY_SEC で消えるようにする。
 *
 * AudioBuffer を作らずに済ませてあるのは、鳴らさずに高さを確かめられるようにするため
 * (テストがここを直接叩いて、アプリのピッチ検出に通している)。
 */
export function pluckSamples(sampleRate: number, midi: number, lenSec = LEN_SEC): Float32Array {
  const f = freqOf(midi);
  // 平均を取る分だけ遅延が半サンプル伸びるので、その手前を整数長にする
  const n = Math.max(2, Math.round(sampleRate / f - 0.5));
  const period = n + 0.5;
  const len = Math.ceil(lenSec * sampleRate);
  const d = new Float32Array(len);
  const damp = Math.pow(0.001, 1 / (f * DECAY_SEC));

  const rnd = lcg(midi);
  const harmonics = Math.max(1, Math.min(14, Math.floor(period / 2)));
  let peak = 0;
  for (let h = 1; h <= harmonics; h++) {
    const amp = 1 / Math.pow(h, 1.2);
    const phase = rnd() * Math.PI * 2;
    for (let i = 0; i <= n; i++) d[i] += amp * Math.sin((2 * Math.PI * h * i) / period + phase);
  }
  for (let i = 0; i <= n; i++) peak = Math.max(peak, Math.abs(d[i]));
  if (peak > 0) for (let i = 0; i <= n; i++) d[i] /= peak;

  for (let i = n + 1; i < len; i++) d[i] = (d[i - n] + d[i - n - 1]) * 0.5 * damp;

  // 弾いた頭のプツッという音を丸める
  const atk = Math.max(1, Math.round(sampleRate * 0.002));
  for (let i = 0; i < atk; i++) d[i] *= i / atk;
  return d;
}

function render(ctx: BaseAudioContext, midi: number): AudioBuffer {
  const buf = ctx.createBuffer(1, Math.ceil(LEN_SEC * ctx.sampleRate), ctx.sampleRate);
  buf.getChannelData(0).set(pluckSamples(ctx.sampleRate, midi));
  return buf;
}

/** ミュート (チャッ) の音。高さを持たないので1つ焼けば足りる */
function renderMute(ctx: BaseAudioContext): AudioBuffer {
  const sr = ctx.sampleRate;
  const len = Math.ceil(0.09 * sr);
  const buf = ctx.createBuffer(1, len, sr);
  const d = buf.getChannelData(0);
  let lp = 0;
  for (let i = 0; i < len; i++) {
    lp += (Math.random() * 2 - 1 - lp) * 0.35;
    d[i] = lp * Math.pow(1 - i / len, 3);
  }
  return buf;
}

/** ベンドで上げきるまでの秒数と、ビブラートの速さ・深さ */
const BEND_SEC = 0.16;
const VIBRATO_HZ = 5.5;
const VIBRATO_CENTS = 30;
/** スライドで移る秒数。着く時刻にちょうど目的の高さになる */
const SLIDE_SEC = 0.08;

/** 鳴っている弦1本。ハンマリングなどは、これの高さを途中で変えて表す */
type Voice = { src: AudioBufferSourceNode; gain: GainNode; midi: number };

export class Pluck {
  private cache = new Map<number, AudioBuffer>();
  private mute: AudioBuffer | null = null;
  private out: GainNode;
  /** 弦ごとに、いま鳴っている音。OPEN と同じ並び */
  private voices: (Voice | null)[] = [null, null, null, null];

  constructor(
    private ctx: AudioContext,
    volume: number,
  ) {
    this.out = ctx.createGain();
    this.out.gain.value = volume;
    this.out.connect(ctx.destination);
  }

  private buf(midi: number): AudioBuffer {
    let b = this.cache.get(midi);
    if (!b) {
      b = render(this.ctx, midi);
      this.cache.set(midi, b);
    }
    return b;
  }

  private fire(t: number, buf: AudioBuffer, gain: number): void {
    const s = this.ctx.createBufferSource();
    s.buffer = buf;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    s.connect(g);
    g.connect(this.out);
    s.start(t);
  }

  /** 弦を弾き直す。同じ弦で鳴っていた音は、そこで止まる */
  private sound(t: number, str: number, midi: number, gain: number): Voice {
    this.damp(t, str);
    const src = this.ctx.createBufferSource();
    src.buffer = this.buf(midi);
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(g);
    g.connect(this.out);
    src.start(t);
    const v = { src, gain: g, midi };
    this.voices[str] = v;
    return v;
  }

  /** その弦の音を止める。指で触れて止めたくらいの速さで消す */
  private damp(t: number, str: number): void {
    const v = this.voices[str];
    if (!v) return;
    v.gain.gain.setTargetAtTime(0, t, 0.012);
    v.src.stop(t + 0.1);
    this.voices[str] = null;
  }

  private muted(t: number, vol: number): void {
    if (!this.mute) this.mute = renderMute(this.ctx);
    this.fire(t, this.mute, vol);
  }

  /**
   * コードを1回弾く。
   * ダウンは4弦から1弦へ、アップは1弦から4弦へ、少しずつずらしてなでる。
   * ずらさないと和音が一度に出て、ウクレレというより鍵盤の音になる
   */
  strum(t: number, midi: number[], dir: Stroke, vol: number): void {
    if (dir === 'x') {
      for (let s = 0; s < 4; s++) this.damp(t, s);
      this.muted(t, vol);
      return;
    }
    if (midi.length < 4) return;
    const down = dir === 'D';
    const spread = down ? SPREAD_DOWN : SPREAD_UP;
    const order = down ? [0, 1, 2, 3] : [3, 2, 1, 0];
    order.forEach((s, k) => {
      // アップは弦をなで切らないことが多いので、低い弦ほど弱くする
      const gain = down ? 1 : 0.55 + 0.15 * k;
      this.sound(t + k * spread, s, midi[s], gain * 0.9 * vol);
    });
  }

  /**
   * TAB 譜の音を弾く。picks が空なら、鳴っている音をすべて止める (休み)。
   * ハンマリング・プリング・スライドは弾き直さず、鳴っている音の高さだけを変える
   */
  tab(t: number, picks: Pick[], vol: number): void {
    if (!picks.length) {
      for (let s = 0; s < 4; s++) this.damp(t, s);
      return;
    }
    for (const p of picks) {
      const midi = OPEN[p.str] + p.fret;
      switch (p.tech) {
        case 'dead':
          this.damp(t, p.str);
          this.muted(t, 0.5 * vol);
          break;
        case 'harmonic':
          this.sound(t, p.str, OPEN[p.str] + HARMONIC[p.fret], 0.6 * vol);
          break;
        case 'hammer':
        case 'pull':
        case 'slide': {
          const v = this.voices[p.str];
          if (!v) {
            this.sound(t, p.str, midi, 0.5 * vol);
            break;
          }
          const rate = v.src.playbackRate;
          const to = Math.pow(2, (midi - v.midi) / 12);
          if (p.tech === 'slide') {
            const from = Math.pow(2, (OPEN[p.str] + (p.from ?? p.fret) - v.midi) / 12);
            rate.setValueAtTime(from, Math.max(this.ctx.currentTime, t - SLIDE_SEC));
            rate.linearRampToValueAtTime(to, t);
          } else {
            rate.setValueAtTime(to, t);
          }
          break;
        }
        case 'bend': {
          const v = this.sound(t, p.str, midi, 0.9 * vol);
          const up = Math.pow(2, ((p.bendTo ?? p.fret) - p.fret) / 12);
          v.src.playbackRate.setValueAtTime(1, t + 0.04);
          v.src.playbackRate.linearRampToValueAtTime(up, t + 0.04 + BEND_SEC);
          break;
        }
        case 'vibrato': {
          const v = this.sound(t, p.str, midi, 0.9 * vol);
          const lfo = this.ctx.createOscillator();
          lfo.frequency.value = VIBRATO_HZ;
          const depth = this.ctx.createGain();
          depth.gain.value = VIBRATO_CENTS;
          lfo.connect(depth);
          depth.connect(v.src.detune);
          lfo.start(t + 0.12);
          lfo.stop(t + LEN_SEC);
          break;
        }
        default:
          this.sound(t, p.str, midi, 0.9 * vol);
      }
    }
  }

  /**
   * 主旋律を1音鳴らす。ウクレレと聞き分けられるよう、弦ではなく三角波で、
   * 音符の長さだけ伸ばす。続く音とつながって聞こえないよう、終わりを少し切る
   */
  note(t: number, midi: number, dur: number, vol: number): void {
    const o = this.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = freqOf(midi);
    const g = this.ctx.createGain();
    const end = t + Math.max(0.05, dur * 0.9);
    const peak = 0.5 * vol;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.01);
    g.gain.setValueAtTime(peak, end - 0.03);
    g.gain.linearRampToValueAtTime(0, end);
    o.connect(g);
    g.connect(this.out);
    o.start(t);
    o.stop(end);
  }

  dispose(): void {
    this.voices.fill(null);
    this.out.disconnect();
    this.cache.clear();
    this.mute = null;
  }
}
