// 身長・体重のグラフと、1日あたりの体重変動の計算（純粋関数）。評価や判定はしない
import type { CurveRow } from './growthCurveData';

export const DAY_MS = 86400000;
/** これより短い間隔は、授乳や排泄の前後の差が1日分に拡大されるため、変動の計算に使わない */
export const MIN_INTERVAL_MS = DAY_MS / 2;

export interface GrowthPoint { id: string; t: number; v: number }
export interface WeightChange { from: GrowthPoint; to: GrowthPoint; days: number; gain: number; perDay: number }

/** 値のある記録だけを古い順に並べる */
export function growthPoints(
  rows: { id: string; occurredAt: Date; payload: Record<string, unknown> }[],
  key: 'heightCm' | 'weightGrams',
): GrowthPoint[] {
  return rows
    .filter((r) => typeof r.payload[key] === 'number')
    .map((r) => ({ id: r.id, t: r.occurredAt.getTime(), v: r.payload[key] as number }))
    .sort((a, b) => a.t - b.t);
}

function change(from: GrowthPoint, to: GrowthPoint): WeightChange {
  const days = (to.t - from.t) / DAY_MS;
  const gain = to.v - from.v;
  return { from, to, days, gain, perDay: gain / days };
}

/** 各測定について、12時間以上前の直近の測定からの変動（古い順の点を渡す） */
export function changesFromPrevious(points: GrowthPoint[]): WeightChange[] {
  const out: WeightChange[] = [];
  points.forEach((to, i) => {
    for (let j = i - 1; j >= 0; j--) {
      if (to.t - points[j].t >= MIN_INTERVAL_MS) { out.push(change(points[j], to)); break; }
    }
  });
  return out;
}

/** 期間 [start, end) の最初と最後の測定の間の変動。測定が足りなければ null */
export function changeInPeriod(points: GrowthPoint[], start: number, end: number): WeightChange | null {
  const inside = points.filter((p) => p.t >= start && p.t < end);
  const from = inside[0];
  const to = inside[inside.length - 1];
  return from && to.t - from.t >= MIN_INTERVAL_MS ? change(from, to) : null;
}

export function signedInt(n: number): string {
  const r = Math.round(n);
  return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : '0';
}

/** min〜max を覆う、きりのよい目盛り（1・2・5 刻み） */
export function niceTicks(min: number, max: number, minStep: number, intervals = 5): number[] {
  const raw = Math.max((max - min) / intervals, minStep);
  const mag = 10 ** Math.floor(Math.log10(raw) + 1e-9);
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw * (1 - 1e-9))!;
  const a = Math.floor(min / step + 1e-9);
  const b = Math.max(Math.ceil(max / step - 1e-9), a + 1);
  return Array.from({ length: b - a + 1 }, (_, i) => Number(((a + i) * step).toFixed(6)));
}

export const MONTH_DAYS = 365.25 / 12;

/** 横軸の目盛り（起点からの日数）。長い期間は月、短い期間は日で刻む。ラベルは通常2桁まで */
export function ageTicks(d0: number, d1: number): { unit: '日' | 'か月'; ticks: { d: number; label: string }[] } {
  const span = d1 - d0;
  const months = d1 > 99 || span > 70;
  const size = months ? MONTH_DAYS : 1;
  const steps = months ? [1, 2, 3, 6, 12, 24] : [1, 2, 5, 7, 10, 20];
  const step = steps.find((s) => span / size / s <= 8) ?? steps[steps.length - 1];
  const ticks: { d: number; label: string }[] = [];
  for (let n = Math.max(0, Math.ceil(d0 / size / step - 1e-9)) * step; n * size <= d1 + 1e-9; n += step) ticks.push({ d: n * size, label: String(n) });
  return { unit: months ? 'か月' : '日', ticks };
}

/** 発育曲線を [d0, d1] で切り出す。端は直線補間し、データの範囲外には延ばさない */
export function clipCurve(rows: readonly CurveRow[], d0: number, d1: number): number[][] {
  const lo = Math.max(d0, rows[0][0]);
  const hi = Math.min(d1, rows[rows.length - 1][0]);
  if (lo >= hi) return [];
  const at = (d: number): number[] => {
    const i = Math.max(1, rows.findIndex((r) => r[0] >= d));
    const a = rows[i - 1], b = rows[i];
    const k = (d - a[0]) / (b[0] - a[0]);
    return [d, ...a.slice(1).map((v, j) => v + (b[j + 1] - v) * k)];
  };
  return [at(lo), ...rows.filter((r) => r[0] > lo && r[0] < hi).map((r) => [...r]), at(hi)];
}
