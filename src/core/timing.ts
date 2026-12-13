/** 拍とのズレの見方。採点の文言・画面の色・自動補正で共有する */

/** ±50ms までジャスト、±110ms までは早め/遅め、それ以上は外れ */
export function timingClass(ms: number): 'good' | 'warn' | 'miss' {
  const a = Math.abs(ms);
  return a <= 50 ? 'good' : a <= 110 ? 'warn' : 'miss';
}

export function median(a: number[]): number {
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
