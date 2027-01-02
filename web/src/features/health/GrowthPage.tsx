// 成長（身長・体重）。発育曲線は目安として重ねるだけで、評価や判定はしない
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { createEvent } from '../../lib/db';
import { api, apiErrorMessage, toApiError } from '../../lib/api';
import { useFamily } from '../../context';
import { Button, Card, ConflictNotice, EmptyState, Field, SegmentedControl, Sheet, TextInput, TimeInput, useToast } from '../../components';
import { useIds, useRecentEvents, PageHeader, WhenField, newWhen, resolveWhen, tsToDate, dateTimeText } from './shared';
import { gramsToKgText, kgToGrams, parseNum, validateGrowth } from './logic/units';
import { changeInPeriod, changesFromPrevious, DAY_MS, growthPoints, signedInt, type GrowthPoint, type WeightChange } from './logic/growth';
import { GrowthChart, WeightChangeChart, type TimeFrame } from './GrowthCharts';
import { dayRange, formatDateJa, rangeOfDays, toDateStr } from '../../lib/time';
import type { EventPayloadMap } from '../../types/models';

interface Row { id: string; occurredAt: Date; payload: EventPayloadMap['growth']; revision: number; pending?: boolean }

const MAX_ROWS = 500;
const INITIAL_ROWS = 30;

function sizeText(p: EventPayloadMap['growth']): string {
  return [p.heightCm !== undefined ? `身長 ${p.heightCm} cm` : '', p.weightGrams !== undefined ? `体重 ${gramsToKgText(p.weightGrams)} kg` : ''].filter(Boolean).join('、');
}

export function GrowthPage() {
  const { familyId, childId } = useIds();
  const { child } = useFamily();
  const { data, loading } = useRecentEvents(['growth'], MAX_ROWS);
  const [sheet, setSheet] = useState<{ row: Row | null; seq: number } | null>(null);
  const [showAll, setShowAll] = useState(false);
  const birthDate = child?.birthDate ?? null;
  const sex = child?.sex ?? null;
  const missing = [birthDate ? '' : '出生日', sex ? '' : '性別'].filter(Boolean).join('と');
  const rows = useMemo<Row[]>(() => data.map((e) => ({ id: e.id, occurredAt: tsToDate(e.occurredAt), payload: e.payload as EventPayloadMap['growth'], revision: e.revision, pending: e._pending })), [data]);
  const weights = useMemo(() => growthPoints(rows, 'weightGrams'), [rows]);
  const weightsKg = useMemo(() => weights.map((p) => ({ ...p, v: p.v / 1000 })), [weights]);
  const heights = useMemo(() => growthPoints(rows, 'heightCm'), [rows]);
  const changes = useMemo(() => changesFromPrevious(weights), [weights]);
  const changeById = useMemo(() => new Map(changes.map((c) => [c.to.id, c])), [changes]);
  const frame = useMemo<TimeFrame>(() => {
    const ts = rows.map((r) => r.occurredAt.getTime());
    const first = Math.min(...ts), last = Math.max(...ts);
    const origin = birthDate ? dayRange(birthDate).start.getTime() : first;
    const d1 = (last - origin) / DAY_MS;
    return { origin, d0: Math.min(0, (first - origin) / DAY_MS), d1: birthDate ? Math.max(d1 * 1.05, 28) : Math.max(d1, 1), hasBirth: !!birthDate };
  }, [rows, birthDate]);
  const openSheet = (row: Row | null) => setSheet((s) => ({ row, seq: (s?.seq ?? 0) + 1 }));
  const shown = showAll ? rows : rows.slice(0, INITIAL_ROWS);
  return (
    <div className="page">
      <PageHeader title="身長・体重" />
      <Button variant="primary" onClick={() => openSheet(null)} disabled={!familyId || !childId}>身長・体重を記録</Button>
      <p className="small muted">数値の記録と推移の表示のみで、成長の評価や診断はしません。気になることは健診や医療機関で相談してください。</p>
      {loading ? <p className="muted" role="status">読み込み中…</p> : rows.length === 0 ? <EmptyState title="まだ記録がありません" icon="growth" /> : (
        <>
          <Card>
            <div className="stack">
              {missing && <p className="small muted">発育曲線を表示するには、<Link to="/more/children">設定で{missing}を登録</Link>してください。</p>}
              <GrowthChart points={weightsKg} label="体重" unit="kg" metric="weightKg" frame={frame} sex={sex} />
              <GrowthChart points={heights} label="身長" unit="cm" metric="heightCm" frame={frame} sex={sex} />
              <p className="small muted">横軸は{birthDate ? '生まれて' : '最初の測定'}からの日数・月数です。</p>
              {!missing && (
                <p className="small muted">
                  灰色の線は{sex === 'male' ? '男の子' : '女の子'}の発育曲線で、下から 3・10・25・50（破線、中央値）・75・90・97 パーセンタイル。線から外れていても、それだけで異常を示すものではありません。早産の修正月齢には対応していません。
                  <br />
                  「<a href="https://www.cfa.go.jp/policies/boshihoken/r5-nyuuyoujityousa" target="_blank" rel="noreferrer">令和5年乳幼児身体発育調査</a>」（こども家庭庁）を加工して作成（<a href="https://www.digital.go.jp/resources/open_data/public_data_license_v1.0" target="_blank" rel="noreferrer">PDL1.0</a>）
                </p>
              )}
            </div>
          </Card>
          <WeightChangeCard weights={weights} changes={changes} frame={frame} />
          <Card>
            <table className="hl-table">
              <caption className="small muted" style={{ textAlign: 'left' }}>測定日ごとの記録（「修正」から修正・削除できます）</caption>
              <thead><tr><th>測定日</th><th>身長</th><th>体重</th><th>操作</th></tr></thead>
              <tbody>
                {shown.map((r) => {
                  const c = changeById.get(r.id);
                  return (
                    <tr key={r.id}>
                      <td>{formatDateJa(toDateStr(r.occurredAt))}{r.pending ? '（未同期）' : ''}<div className="muted">{dateTimeText(r.occurredAt).slice(-5)}</div></td>
                      <td>{r.payload.heightCm !== undefined ? `${r.payload.heightCm} cm` : '—'}</td>
                      <td className="hl-nowrap">
                        {r.payload.weightGrams !== undefined ? `${gramsToKgText(r.payload.weightGrams)} kg` : '—'}
                        {c && <div className="muted">{signedInt(c.perDay)} g/日</div>}
                      </td>
                      <td><Button variant="ghost" disabled={r.pending} aria-label={`${formatDateJa(toDateStr(r.occurredAt))}の記録を修正・削除`} onClick={() => openSheet(r)}>修正</Button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.length > shown.length && <Button block onClick={() => setShowAll(true)}>すべて表示（{rows.length}件）</Button>}
            {rows.some((r) => r.pending) && <p className="small muted">未同期の記録は、共有されると修正・削除できます。</p>}
            {rows.length >= MAX_ROWS && <p className="small muted">新しい{MAX_ROWS}件までを表示・計算しています。</p>}
          </Card>
        </>
      )}
      {familyId && childId && sheet && (
        <GrowthSheet key={sheet.seq} row={sheet.row} latest={rows.find((r) => r.id === sheet.row?.id)} onClose={() => setSheet(null)} />
      )}
    </div>
  );
}

function ChangeSummary({ change, title }: { change: WeightChange; title: string }) {
  const day = (p: GrowthPoint) => formatDateJa(toDateStr(new Date(p.t)));
  return (
    <div>
      <div className="small">{title}</div>
      <div className="hl-rate">{signedInt(change.perDay)} g/日</div>
      <div className="small muted">
        {day(change.from)} {gramsToKgText(change.from.v)} kg → {day(change.to)} {gramsToKgText(change.to.v)} kg（{change.days.toFixed(1)}日間で {signedInt(change.gain)} g）
      </div>
    </div>
  );
}

function WeightChangeCard({ weights, changes, frame }: { weights: GrowthPoint[]; changes: WeightChange[]; frame: TimeFrame }) {
  const [mode, setMode] = useState<'previous' | 'period'>('previous');
  const [fromInput, setFrom] = useState<string | null>(null);
  const [toInput, setTo] = useState<string | null>(null);
  const latest = changes[changes.length - 1];
  if (!latest) return <Card><p className="small muted">1日あたりの体重変動: 12時間以上あけて体重を2回以上記録すると表示されます。</p></Card>;
  // 未指定のうちは、記録のある全期間
  const from = fromInput ?? toDateStr(new Date(weights[0].t));
  const to = toInput ?? toDateStr(new Date(weights[weights.length - 1].t));
  const valid = from !== '' && to !== '' && from <= to;
  const range = valid ? rangeOfDays(from, to) : null;
  const start = range?.start.getTime() ?? 0, end = range?.end.getTime() ?? 0;
  const total = range && changeInPeriod(weights, start, end);
  const inside = changes.filter((c) => c.from.t >= start && c.to.t < end);
  return (
    <Card>
      <div className="stack">
        <SegmentedControl ariaLabel="体重変動の計算方法" value={mode} onChange={setMode} options={[{ value: 'previous', label: '前回の測定から' }, { value: 'period', label: '期間を指定' }]} />
        {mode === 'previous' ? (
          <>
            <ChangeSummary change={latest} title="最新の測定" />
            <WeightChangeChart changes={changes} frame={frame} />
          </>
        ) : (
          <>
            <div className="hl-grid2">
              <Field label="開始日">{({ id }) => <TextInput id={id} type="date" value={from} onChange={(e) => setFrom(e.target.value)} />}</Field>
              <Field label="終了日">{({ id }) => <TextInput id={id} type="date" value={to} onChange={(e) => setTo(e.target.value)} />}</Field>
            </div>
            {!valid ? <p className="small ch-field__error" role="alert">開始日と終了日を正しい順で指定してください</p>
              : !total ? <p className="small muted" role="status">この期間には、12時間以上あいた体重の記録が2件ありません。</p>
                : (
                  <>
                    <ChangeSummary change={total} title="期間内の最初と最後の測定から計算" />
                    <WeightChangeChart changes={inside} frame={{ ...frame, d0: (total.from.t - frame.origin) / DAY_MS, d1: (total.to.t - frame.origin) / DAY_MS }} />
                  </>
                )}
          </>
        )}
        <p className="small muted">棒の幅は測定の間隔です。授乳や排泄の影響が大きいため、間隔が12時間未満の測定どうしは比べず、さらに前の測定と比べます。</p>
      </div>
    </Card>
  );
}

/** 新規の記録と、既存の記録の修正・削除。row は開いた時点の内容（競合の検出に使う）、latest は現在の内容 */
function GrowthSheet({ row, latest, onClose }: { row: Row | null; latest?: Row; onClose: () => void }) {
  const { familyId, childId } = useIds();
  const toast = useToast();
  const [height, setHeight] = useState(row?.payload.heightCm?.toString() ?? '');
  const [kg, setKg] = useState(row?.payload.weightGrams !== undefined ? gramsToKgText(row.payload.weightGrams) : '');
  const [place, setPlace] = useState(row?.payload.measurementPlace ?? '');
  const [when, setWhen] = useState(row ? { mode: 'custom' as const, at: row.occurredAt } : newWhen());
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState('');
  const [conflictRev, setConflictRev] = useState<number | null>(null);
  const hv = parseNum(height);
  const wg = kgToGrams(kg);
  const bad = (height.trim() !== '' && hv === null) || (kg.trim() !== '' && wg === null);
  const future = when.mode === 'custom' && when.at.getTime() > Date.now() + 10 * 60000;
  const err = bad ? '数字で入力してください' : validateGrowth(hv, wg) ?? (future ? '測定日時が未来になっています' : null);

  const fail = (e: unknown) => {
    const a = toApiError(e);
    if (a.isConflict && a.conflict) { setConflictRev(a.conflict.currentRevision); setError(''); } else setError(apiErrorMessage(e));
  };
  const submit = async () => {
    setTouched(true);
    if (err || !familyId || !childId) return;
    if (row) {
      setBusy('save'); setError('');
      try {
        await api.updateEvent({
          familyId, childId, eventId: row.id, expectedRevision: conflictRev ?? row.revision,
          patch: { occurredAt: resolveWhen(when).toISOString(), payload: { heightCm: hv, weightGrams: wg, measurementPlace: place.trim() || null } },
        });
        toast.show('修正しました');
        onClose();
      } catch (e) { fail(e); setBusy(null); }
      return;
    }
    const payload: EventPayloadMap['growth'] = {};
    if (hv !== null) payload.heightCm = hv;
    if (wg !== null) payload.weightGrams = wg;
    if (place.trim()) payload.measurementPlace = place.trim();
    createEvent(familyId, childId, { type: 'growth', occurredAt: resolveWhen(when), payload });
    toast.show('身長・体重を記録しました');
    onClose();
  };
  const remove = async () => {
    if (!row || !familyId || !childId || !window.confirm('この記録を削除しますか？一覧とグラフから外れます。')) return;
    const target = { familyId, childId, eventId: row.id };
    setBusy('delete'); setError('');
    try {
      const { revision } = await api.setEventStatus({ ...target, expectedRevision: conflictRev ?? row.revision, status: 'void' });
      toast.show('削除しました', {
        action: {
          label: '元に戻す',
          onClick: () => {
            api.setEventStatus({ ...target, expectedRevision: revision, status: 'active' })
              .then(() => toast.show('元に戻しました'), (e) => toast.show(apiErrorMessage(e), { tone: 'error' }));
          },
        },
      });
      onClose();
    } catch (e) { fail(e); setBusy(null); }
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={row ? '身長・体重を修正' : '身長・体重を記録'}
      footer={<Button variant="primary" block loading={busy === 'save'} disabled={busy !== null} onClick={() => void submit()}>{row ? '修正を保存' : '記録する'}</Button>}
    >
      <div className="stack">
        {conflictRev !== null && (
          <ConflictNotice
            onRetry={() => void submit()}
            message={`あなたの入力は残してあります。${latest ? `最新の内容は「${dateTimeText(latest.occurredAt)} ${sizeText(latest.payload)}」です。` : 'この記録は削除された可能性があります。'}確認してから操作し直してください。`}
          />
        )}
        {error && <div className="small ch-field__error" role="alert">{error}</div>}
        {touched && err && <div className="small ch-field__error" role="alert">{err}</div>}
        <Field label="身長（cm）" optional>{({ id }) => <TextInput id={id} inputMode="decimal" value={height} onChange={(e) => setHeight(e.target.value)} placeholder="50.5" />}</Field>
        <Field label="体重（kg）" optional hint="kgで入力すると g に変換して保存します（例 3.456kg → 3456g）">
          {({ id }) => <TextInput id={id} inputMode="decimal" value={kg} onChange={(e) => setKg(e.target.value)} placeholder="3.456" />}
        </Field>
        <Field label="測定した場所" optional>{({ id }) => <TextInput id={id} maxLength={200} value={place} onChange={(e) => setPlace(e.target.value)} placeholder="自宅／健診／病院" />}</Field>
        {row
          ? <TimeInput label="測定日時" withDate value={when.at} onChange={(at) => setWhen({ mode: 'custom', at })} />
          : <WhenField value={when} onChange={setWhen} label="測定日時" />}
        {row && <Button variant="danger" block loading={busy === 'delete'} disabled={busy !== null} onClick={() => void remove()}>この記録を削除</Button>}
      </div>
    </Sheet>
  );
}
