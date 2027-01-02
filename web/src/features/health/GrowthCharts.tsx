// 身長・体重のグラフ（SVG）。評価や判定はしない
import { ageTicks, clipCurve, DAY_MS, niceTicks, signedInt, type GrowthPoint, type WeightChange } from './logic/growth';
import { GROWTH_CURVE, PERCENTILES, type CurveSex, type GrowthMetric } from './logic/growthCurveData';
import { toDateStr } from '../../lib/time';

const W = 320, H = 190, L = 30, R = 24, T = 10, B = 24;

/** 横軸の範囲。origin（出生日、未登録なら最初の測定）からの日数で表す */
export interface TimeFrame { origin: number; d0: number; d1: number; hasBirth: boolean }

const shortDate = (t: number) => toDateStr(new Date(t)).slice(5).replace('-', '/');
const dayOf = (f: TimeFrame, t: number) => (t - f.origin) / DAY_MS;
const xOf = (f: TimeFrame, d: number) => L + ((d - f.d0) / (f.d1 - f.d0)) * (W - L - R);

function Axes({ frame, ticks, y }: { frame: TimeFrame; ticks: number[]; y: (v: number) => number }) {
  const { unit, ticks: xs } = ageTicks(frame.d0, frame.d1);
  return (
    <>
      {ticks.map((v) => (
        <g key={v}>
          <line className="grid" x1={L} x2={W - R} y1={y(v)} y2={y(v)} />
          <text x={L - 4} y={y(v) + 3.5} textAnchor="end">{v < 0 ? `−${-v}` : v}</text>
        </g>
      ))}
      <line className="axis" x1={L} y1={H - B} x2={W - R} y2={H - B} />
      {xs.map((t) => (
        <g key={t.d}>
          <line className="axis" x1={xOf(frame, t.d)} x2={xOf(frame, t.d)} y1={H - B} y2={H - B + 3} />
          <text x={xOf(frame, t.d)} y={H - B + 14} textAnchor="middle">{t.label}</text>
        </g>
      ))}
      <text x={W - 1} y={H - B + 14} textAnchor="end">{unit}</text>
    </>
  );
}

export function GrowthChart({ points, label, unit, metric, frame, sex }: {
  points: GrowthPoint[]; label: string; unit: string; metric: GrowthMetric; frame: TimeFrame; sex: CurveSex | null;
}) {
  const curve = sex && frame.hasBirth ? clipCurve(GROWTH_CURVE[metric][sex], frame.d0, frame.d1) : [];
  if (points.length === 0 || (points.length < 2 && curve.length === 0)) {
    return <p className="small muted">{label}: {points.length === 0 ? '記録するとグラフが表示されます。' : '2件以上記録すると推移が表示されます。'}</p>;
  }
  const vs = [...points.map((p) => p.v), ...curve.flatMap((r) => [r[1], r[7]])];
  const max = Math.max(...vs);
  // 10 以上は整数、10 未満は小数第1位までの目盛りにして、ラベルを2桁に収める（100cm 以上のみ3桁）
  const ticks = niceTicks(Math.min(...vs), max, max >= 10 ? 1 : 0.1);
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const y = (v: number) => H - B - ((v - lo) / (hi - lo)) * (H - T - B);
  const x = (d: number) => xOf(frame, d);
  const path = (ps: [number, number][]) => ps.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join(' ');
  const curvePath = (i: number) => path(curve.map((r) => [x(r[0]), y(r[i])]));
  const last = curve[curve.length - 1];
  return (
    <figure className="hl-figure">
      <figcaption className="small"><strong>{label}の推移</strong>（{unit}）</figcaption>
      <svg className="hl-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${label}の推移の折れ線グラフ。${points.length}件${curve.length ? '。発育曲線つき' : ''}`}>
        {curve.length > 0 && (
          <path className="band" d={`${curvePath(1)} ${path([...curve].reverse().map((r) => [x(r[0]), y(r[7])])).replace('M', 'L')} Z`} />
        )}
        <Axes frame={frame} ticks={ticks} y={y} />
        {curve.length > 0 && PERCENTILES.map((p, i) => <path key={p} className={p === 50 ? 'curve curve--mid' : 'curve'} d={curvePath(i + 1)} />)}
        {last && [3, 50, 97].map((p) => (
          <text key={p} x={x(last[0]) + 3} y={y(last[PERCENTILES.indexOf(p as 3) + 1]) + 3.5}>{p}</text>
        ))}
        <path className="line" d={path(points.map((p) => [x(dayOf(frame, p.t)), y(p.v)]))} />
        {points.map((p) => (
          <circle key={p.id} className="dot" cx={x(dayOf(frame, p.t))} cy={y(p.v)} r={3}><title>{`${shortDate(p.t)} ${p.v} ${unit}`}</title></circle>
        ))}
      </svg>
    </figure>
  );
}

/** 1日あたりの体重変動。棒の幅が測定の間隔、高さが g/日 */
export function WeightChangeChart({ changes, frame }: { changes: WeightChange[]; frame: TimeFrame }) {
  const vs = changes.map((c) => c.perDay);
  const ticks = niceTicks(Math.min(0, ...vs), Math.max(0, ...vs), 1, 4);
  const lo = ticks[0], hi = ticks[ticks.length - 1];
  const y = (v: number) => H - B - ((v - lo) / (hi - lo)) * (H - T - B);
  return (
    <figure className="hl-figure">
      <figcaption className="small"><strong>1日あたりの体重変動</strong>（g/日）</figcaption>
      <svg className="hl-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`1日あたりの体重変動の棒グラフ。${changes.length}件`}>
        <Axes frame={frame} ticks={ticks} y={y} />
        {changes.map((c) => {
          const x0 = xOf(frame, dayOf(frame, c.from.t)), x1 = xOf(frame, dayOf(frame, c.to.t));
          const w = Math.max(x1 - x0 - 1, 1.5);
          return (
            <rect key={c.to.id} className="bar" x={x1 - w} width={w} y={Math.min(y(c.perDay), y(0))} height={Math.max(Math.abs(y(c.perDay) - y(0)), 0.5)}>
              <title>{`${shortDate(c.from.t)}〜${shortDate(c.to.t)} ${signedInt(c.perDay)} g/日`}</title>
            </rect>
          );
        })}
        <line className="axis" x1={L} x2={W - R} y1={y(0)} y2={y(0)} />
      </svg>
    </figure>
  );
}
