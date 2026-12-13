import { useEffect, useMemo, useRef, useState } from 'react';
import { COUNT_IN, type TrainerEngine } from '../audio/engine';
import type { CardVerdict } from '../core/report';
import { hitsInRange, legatoInRange, placeRange, type Pick, type Tech, type Timeline } from '../core/timeline';
import { useFrame } from '../hooks/useEngine';
import { FretMini } from './FretMini';

/** ゲート (鳴らす位置) をレーンのどこに置くか */
const GATE_RATIO = 0.28;
/** ゲートより左に残して見せる数 / 先に見せる数 */
const PAST = 1;
const AHEAD = 4;
const CARD_W = 64;
/** 通過したカードを止めておく位置。採点が出るまで見えている必要がある */
const PARK_X = 4;
/** TAB 譜の線の高さ (レーンの下端から px)。4弦がいちばん下で、1弦がいちばん上 */
const TAB_BOTTOM = 11;
const TAB_ROW = 16;
const tabY = (str: number): number => TAB_BOTTOM + str * TAB_ROW;
/** 線の左端に出す弦の名前。OPEN と同じ並び */
const TAB_LABEL = ['4弦', '3弦', '2弦', '1弦'];

/** TAB 譜の1音の書き方。技法は TAB 譜でよく見る記号にする */
function tabText(p: Pick): string {
  switch (p.tech) {
    case 'dead':
      return '×';
    case 'harmonic':
      return `<${p.fret}>`;
    case 'hammer':
      return `h${p.fret}`;
    case 'pull':
      return `p${p.fret}`;
    case 'slide':
      return `${p.fret > (p.from ?? 0) ? '/' : '\\'}${p.fret}`;
    case 'bend':
      return `${p.fret}b${p.bendTo}`;
    case 'vibrato':
      return `${p.fret}~`;
    default:
      return String(p.fret);
  }
}

type Props = {
  engine: TrainerEngine;
  tl: Timeline;
  /** いま鳴っているコードの絶対番号。カウントイン中と停止中は -1 */
  anchor: number;
  /** 採点の済んだコード。スロット番号で引く */
  verdicts: Map<number, CardVerdict>;
};

/**
 * コードが右から左へ流れてきて、ゲートに乗ったら鳴らすレーン。
 *
 * カードは拍を座標とする1枚の帯の上に置き、帯ごと毎フレーム動かす。
 * カードの入れ替えはコードが変わるときだけなので React に任せ、
 * 位置は transform を1回書き換えるだけにしている。
 */
/** 凡例に出す順と、記号の例・やること */
const LEGEND: { tech: Tech; pick: Pick; text: string }[] = [
  { tech: 'hammer', pick: { str: 3, fret: 5, tech: 'hammer' }, text: 'ハンマリング。弾かずに、指を叩きつけて5フレットを鳴らす' },
  { tech: 'pull', pick: { str: 3, fret: 0, tech: 'pull' }, text: 'プリング。押さえた指を引っかけるように離して、0フレット (開放) を鳴らす' },
  { tech: 'slide', pick: { str: 3, fret: 7, tech: 'slide', from: 5 }, text: 'スライド。押さえたまま指を滑らせて7フレットへ移る' },
  { tech: 'bend', pick: { str: 3, fret: 5, tech: 'bend', bendTo: 7 }, text: 'ベンド。5フレットを弾いてから弦を押し上げ、7フレットの高さまで上げる' },
  { tech: 'vibrato', pick: { str: 3, fret: 3, tech: 'vibrato' }, text: 'ビブラート。弾いたあと、押さえた指を揺らして音を揺らす' },
  { tech: 'harmonic', pick: { str: 3, fret: 12, tech: 'harmonic' }, text: 'ハーモニクス。12フレットの真上に軽く触れるだけで弾く' },
  { tech: 'dead', pick: { str: 3, fret: 0, tech: 'dead' }, text: 'ブラッシング。左手で弦に軽く触れたまま弾き、音程のない音を出す' },
];

const isSlur = (t: Tech | undefined): boolean => t === 'hammer' || t === 'pull' || t === 'slide';

/** その曲で使っている TAB 譜の記号だけを並べる。破線の枠は右手で弾かない音 */
export function TabLegend({ tl }: { tl: Timeline }) {
  const used = useMemo(() => {
    const s = new Set<Tech>();
    for (const h of [...tl.hits, ...tl.legato]) for (const p of h.picks ?? []) if (p.tech) s.add(p.tech);
    return s;
  }, [tl]);
  const items = LEGEND.filter((l) => used.has(l.tech));
  if (!items.length) return null;
  return (
    <dl className="tablegend" aria-label="TAB 譜の記号">
      {items.map((l) => (
        <div key={l.tech}>
          <dt className={isSlur(l.tech) ? 'tabn slur' : 'tabn'}>{tabText(l.pick)}</dt>
          <dd>{l.text}</dd>
        </div>
      ))}
      {items.some((l) => isSlur(l.tech)) && (
        <div>
          <dt className="tabn slur">&nbsp;</dt>
          <dd>破線の枠は、右手で弾かずに左手だけで鳴らす音。直前に弾いた音が鳴っているうちに、左の指で次の音に変える</dd>
        </div>
      )}
    </dl>
  );
}

export function ChordLane({ engine, tl, anchor, verdicts }: Props) {
  const laneRef = useRef<HTMLDivElement>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const countRef = useRef<HTMLDivElement>(null);
  const cardEls = useRef(new Map<number, HTMLDivElement | null>());
  const tabEls = useRef(new Map<HTMLElement, number>());
  const [w, setW] = useState(0);

  useEffect(() => {
    const el = laneRef.current;
    if (!el) return;
    setW(el.clientWidth);
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const gateX = w * GATE_RATIO;
  // 1コードぶんの先が見えるくらいに合わせる。コードが長いほどゆっくり流れる。
  // 楽譜は小節ごとに長さが変わるので、平均で見る
  const avgBeats = tl.cycleBeats / tl.slots.length;
  const pxPerBeat = w > 0 ? (w - gateX) / Math.max(4, avgBeats * 1.6) : 0;

  // まだ1つも鳴らしていないうちは「過去のコード」は無い。楽譜の終わりでは先が無くなる
  const cards = useMemo(
    () => placeRange(tl, Math.max(0, anchor - PAST), Math.max(AHEAD - 1, anchor + AHEAD)),
    [tl, anchor],
  );
  const last = cards[cards.length - 1];
  const from = cards.length ? cards[0].startBeat : 0;
  const to = cards.length ? last.startBeat + last.beats : 0;
  // 楽譜がストロークを決めていれば、鳴らす位置を矢印で出す。TAB 譜はレーンの下に弦とフレットで出す
  const hits = useMemo(() => hitsInRange(tl, from, to), [tl, from, to]);
  // 右手で弾かない音 (ハンマリングなど)。休みは picks が空なので描かない
  const legato = useMemo(() => legatoInRange(tl, from, to).filter((h) => h.picks?.length), [tl, from, to]);
  const hasTab = useMemo(() => tl.hits.some((h) => h.picks) || tl.legato.length > 0, [tl]);

  useFrame(engine, ({ pos, lead }) => {
    const strip = stripRef.current;
    if (!strip) return;
    const p = pos ?? 0;
    strip.style.transform = `translateX(${(gateX - p * pxPerBeat).toFixed(1)}px)`;

    // 鳴らし終えたカードは左端で止める。採点が出るのは通過の約1.5秒後なので、
    // そのまま流すと結果が付く前に画面から出てしまう。
    for (const c of cards) {
      const el = cardEls.current.get(c.index);
      if (!el) continue;
      const x = gateX + (c.startBeat - p) * pxPerBeat - CARD_W / 2;
      const d = c.index === anchor ? Math.max(0, PARK_X - x) : 0;
      const tf = d > 0.5 ? `translateX(${d.toFixed(1)}px)` : '';
      if (el.style.transform !== tf) el.style.transform = tf;
    }
    // TAB 譜は、弾き終えた音を薄くし、つぎに弾く音を大きくする
    if (tabEls.current.size) {
      let next = Infinity;
      for (const b of tabEls.current.values()) if (b >= p - 0.02 && b < next) next = b;
      for (const [el, b] of tabEls.current) {
        el.classList.toggle('done', b < p - 0.02);
        el.classList.toggle('next', b === next);
      }
    }
    // カウントイン中だけ、ゲートの上に残り拍を出す
    const count = countRef.current;
    if (count) {
      // t0 は 0.2秒ぶん先にあるので、頭が COUNT_IN+1 にならないよう抑える
      const text = lead == null ? '' : String(Math.min(COUNT_IN, Math.ceil(lead)));
      if (count.textContent !== text) count.textContent = text;
    }
  });

  return (
    <div className={hasTab ? 'chordlane tab' : 'chordlane'} ref={laneRef} aria-hidden="true">
      {hasTab &&
        TAB_LABEL.map((label, s) => (
          <i key={`l${s}`} className="tabline" style={{ bottom: tabY(s) }}>
            <b>{label}</b>
          </i>
        ))}
      <i className="gatezone" style={{ left: gateX - CARD_W * 0.6, width: CARD_W * 1.2 }} />
      <i className="gate" style={{ left: gateX }} />
      <div className="gate-count" ref={countRef} style={{ left: gateX }} />

      <div className="strip" ref={stripRef}>
        {Array.from({ length: Math.max(0, Math.round(to - from)) }, (_, i) => {
          const beat = from + i;
          const head = cards.some((c) => c.startBeat === beat);
          return (
            <i
              key={`t${beat}`}
              className={head ? 'tick head' : 'tick'}
              style={{ left: beat * pxPerBeat }}
            />
          );
        })}

        {[...hits, ...legato].map((h) =>
          h.picks ? (
            h.picks.map((p) => (
              <i
                key={`h${h.beat}-${p.str}`}
                ref={(el) => {
                  if (el) tabEls.current.set(el, h.beat);
                  else for (const k of tabEls.current.keys()) if (!k.isConnected) tabEls.current.delete(k);
                }}
                className={isSlur(p.tech) ? 'tabn slur' : 'tabn'}
                style={{ left: h.beat * pxPerBeat, bottom: tabY(p.str) }}
              >
                {tabText(p)}
              </i>
            ))
          ) : (
            <i key={`h${h.beat}`} className={`hit h-${h.dir}`} style={{ left: h.beat * pxPerBeat }}>
              {h.dir === 'D' ? '↓' : h.dir === 'U' ? '↑' : '×'}
            </i>
          ),
        )}

        {cards.map((c) => {
          // 採点はゲートを通過したカードに直接出す。結果が付いたカードは薄くしない
          const v = verdicts.get(c.index);
          const state =
            c.index === anchor ? ' played' : c.index < anchor ? ' past' : c.index === anchor + 1 ? ' due' : '';
          return (
            <div
              key={c.index}
              ref={(el) => {
                cardEls.current.set(c.index, el);
                if (!el) cardEls.current.delete(c.index);
              }}
              className={`ct${state}${v ? ` judged j-${v.tone}` : ''}`}
              style={{ left: c.startBeat * pxPerBeat - CARD_W / 2, width: CARD_W }}
            >
              <FretMini chord={c.chord} w={42} />
              <span className="nm">{c.chord}</span>
              {v && (
<span className="vd">{v.label}</span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
