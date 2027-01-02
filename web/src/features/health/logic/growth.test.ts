import { describe, expect, it } from 'vitest';
import { ageTicks, changeInPeriod, changesFromPrevious, clipCurve, DAY_MS, growthPoints, niceTicks, signedInt } from './growth';
import { GROWTH_CURVE } from './growthCurveData';

const p = (id: string, day: number, v: number) => ({ id, t: day * DAY_MS, v });

describe('growthPoints', () => {
  it('値のある記録だけを古い順に返す', () => {
    const rows = [
      { id: 'b', occurredAt: new Date('2026-02-01'), payload: { weightGrams: 4000 } },
      { id: 'a', occurredAt: new Date('2026-01-01'), payload: { weightGrams: 3000, heightCm: 50 } },
    ];
    expect(growthPoints(rows, 'weightGrams').map((x) => x.v)).toEqual([3000, 4000]);
    expect(growthPoints(rows, 'heightCm').map((x) => x.id)).toEqual(['a']);
  });
});

describe('体重変動', () => {
  it('前回からの g/日 を実際の経過時間で計算する', () => {
    const r = changesFromPrevious([p('a', 0, 3000), p('b', 1, 2900), p('c', 11, 3250)]);
    expect(r.map((c) => c.perDay)).toEqual([-100, 35]);
  });
  it('12時間未満の測定は飛ばし、その前の測定と比べる', () => {
    const r = changesFromPrevious([p('a', 0, 3000), p('b', 2, 3060), p('c', 2.1, 3105)]);
    expect(r.map((c) => [c.from.id, c.to.id])).toEqual([['a', 'b'], ['a', 'c']]);
    expect(changesFromPrevious([p('a', 0, 3000), p('b', 0, 3050)])).toEqual([]);
  });
  it('期間内の最初と最後の測定で計算し、終端は含めない', () => {
    const ps = [p('a', 0, 3000), p('b', 5, 3100), p('c', 10, 3300), p('d', 15, 3500)];
    const r = changeInPeriod(ps, 4 * DAY_MS, 15 * DAY_MS)!;
    expect([r.from.id, r.to.id, r.days, r.gain, r.perDay]).toEqual(['b', 'c', 5, 200, 40]);
    expect(changeInPeriod(ps, 4 * DAY_MS, 6 * DAY_MS)).toBeNull();
    expect(changeInPeriod(ps, 20 * DAY_MS, 30 * DAY_MS)).toBeNull();
  });
  it('符号つき表示', () => expect([12.4, -3.6, -0.2].map(signedInt)).toEqual(['+12', '−4', '0']));
});

describe('目盛り', () => {
  it('範囲を覆い、体重のラベルは2桁に収まる', () => {
    for (const [a, b] of [[2.956, 3.456], [2.2, 9.87], [2.3, 12.345], [3.1, 3.1], [9.8, 10.2]]) {
      const t = niceTicks(a, b, b >= 10 ? 1 : 0.1);
      expect(t[0]).toBeLessThanOrEqual(a);
      expect(t[t.length - 1]).toBeGreaterThanOrEqual(b);
      expect(t.length).toBeGreaterThan(1);
      for (const v of t) expect(String(v).replace('.', '').length).toBeLessThanOrEqual(2);
    }
  });
  it('横軸は短期なら日、長期なら月', () => {
    expect(ageTicks(0, 28)).toMatchObject({ unit: '日' });
    const m = ageTicks(0, 400);
    expect(m.unit).toBe('か月');
    expect(m.ticks.map((x) => x.label)).toEqual(['0', '2', '4', '6', '8', '10', '12']);
    for (const d of [30, 75, 100, 365, 2300]) for (const x of ageTicks(0, d).ticks) expect(x.label.length).toBeLessThanOrEqual(2);
  });
});

describe('発育曲線', () => {
  it('原表の値（令和5年調査 表1・表2）と一致する', () => {
    expect(GROWTH_CURVE.weightKg.male[0]).toEqual([0, 2.32, 2.58, 2.8, 3.06, 3.32, 3.56, 3.82]);
    expect(GROWTH_CURVE.weightKg.female.at(-1)).toEqual([2282.8, 15.52, 16.58, 17.85, 19.53, 21.63, 24, 27.01]);
    expect(GROWTH_CURVE.heightCm.male.at(-1)).toEqual([2282.8, 106.3, 108.8, 111.5, 114.5, 117.6, 120.4, 123.2]);
    expect(GROWTH_CURVE.heightCm.female[0]).toEqual([0, 44.5, 46, 47.4, 48.8, 50, 51.1, 52]);
  });
  it('端を補間し、データの外には延ばさない', () => {
    const rows = GROWTH_CURVE.heightCm.male;
    const c = clipCurve(rows, -5, 15);
    expect(c[0][0]).toBe(0);
    expect(c[c.length - 1][0]).toBe(15);
    expect(c[c.length - 1][4]).toBeCloseTo((49.4 + 53.4) / 2);
    expect(clipCurve(rows, 0, 9999).at(-1)![0]).toBe(2282.8);
    expect(clipCurve(rows, 3000, 4000)).toEqual([]);
  });
});
