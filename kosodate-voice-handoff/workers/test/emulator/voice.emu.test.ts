// Firestore エミュレータ上の結合テスト（npm run test:emu）
// 保存ドキュメントが PWA の createEvent と同じ形になること、冪等性、睡眠の状態遷移、家庭スコープを確認する。
import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { eventIdFor } from '../../src/adapter.ts';
import { Firestore } from '../../src/firestore.ts';
import { _resetRateLimit } from '../../src/ratelimit.ts';
import { clientsJson, type Fam, makeCaller, SIGNING_KEY, SIRI_TOKEN_A, SIRI_TOKEN_B, SIRI_TOKEN_OTHER } from '../helpers.ts';
import { signToken } from '../../src/tokens.ts';

const HOST = process.env.FIRESTORE_EMULATOR_HOST;
if (!HOST) throw new Error('FIRESTORE_EMULATOR_HOST is required (use npm run test:emu)');
const PROJECT = `demo-voice-${Date.now()}`;
const fs = new Firestore(PROJECT, `http://${HOST}`, async () => 'owner');

let seq = 0;
const uuid = () => crypto.randomUUID();
const newFam = (): Fam => { seq++; return { familyId: `fam${seq}`, childId: `child${seq}`, papa: `papa${seq}`, mama: `mama${seq}` }; };

async function seedFamily(f: Fam, o: { familyStatus?: string; papaStatus?: string; mamaStatus?: string; noChild?: boolean } = {}) {
  const now = new Date();
  await fs.createIfAbsent(`families/${f.familyId}`, { name: 'テスト家', timezone: 'Asia/Tokyo', ownerUid: f.papa, status: o.familyStatus ?? 'active', memberCount: 2, createdAt: now }, []);
  await fs.createIfAbsent(`families/${f.familyId}/members/${f.papa}`, { uid: f.papa, role: 'owner', status: o.papaStatus ?? 'active', displayName: 'パパ', joinedAt: now }, []);
  await fs.createIfAbsent(`families/${f.familyId}/members/${f.mama}`, { uid: f.mama, role: 'editor', status: o.mamaStatus ?? 'active', displayName: 'ママ', joinedAt: now }, []);
  if (!o.noChild) await fs.createIfAbsent(`families/${f.familyId}/children/${f.childId}`, { nickname: 'テスト', status: 'active', revision: 1 }, []);
}

/** PWA が作ったのと同じ形の記録を直接置く */
async function seedEvent(f: Fam, id: string, type: string, at: Date, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) {
  await fs.createIfAbsent(`families/${f.familyId}/children/${f.childId}/events/${id}`, {
    schemaVersion: 1, childId: f.childId, type, occurredAt: at, recordedAt: at, createdBy: f.mama, updatedBy: f.mama,
    caregiverUid: f.mama, payload, revision: 1, status: 'active', ...extra,
  }, ['createdAt', 'updatedAt']);
}

async function listEvents(f: Fam) {
  const res = await fetch(`http://${HOST}/v1/projects/${PROJECT}/databases/(default)/documents/families/${f.familyId}/children/${f.childId}/events?pageSize=100`, { headers: { Authorization: 'Bearer owner' } });
  const j = (await res.json()) as { documents?: { name: string; fields: Record<string, any> }[] };
  return j.documents ?? [];
}

async function caller(f: Fam, other?: Fam, now?: () => Date, alexaPatch: Record<string, unknown> = {}) {
  return makeCaller({ VOICE_CLIENTS_JSON: await clientsJson(f, other, [], alexaPatch), FIREBASE_PROJECT_ID: PROJECT, FIRESTORE_EMULATOR_HOST: HOST, TOKEN_SIGNING_KEY: SIGNING_KEY }, { now });
}
const post = (token: string, body: unknown) => ({ token, body });
const milk = (ml: number, key = uuid()) => ({ eventType: 'feeding', details: { feedingMode: 'formula', amountMl: ml }, idempotencyKey: key });

before(async () => {
  const r = await fetch(`http://${HOST}/`);
  assert.ok(r.ok, 'emulator not reachable');
});
beforeEach(() => _resetRateLimit());

describe('記録の作成（PWA と同じ形式）', () => {
  test('T01 ミルク120 → 201、DailyEvent と同じフィールド', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const key = uuid();
    const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(120, key)));
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.message, 'ミルク120ミリを記録しました');
    assert.equal(r.json.data.recordId, await eventIdFor('siri-papa', key));
    assert.match(r.json.data.recordId, /^voice_[0-9a-f]{32}$/);

    const docs = await listEvents(f);
    assert.equal(docs.length, 1);
    const d = docs[0].fields;
    assert.deepEqual(Object.keys(d).sort(), ['caregiverUid', 'childId', 'createdAt', 'createdBy', 'occurredAt', 'payload', 'recordedAt', 'revision', 'schemaVersion', 'status', 'type', 'updatedAt', 'updatedBy'].sort());
    assert.equal(d.schemaVersion.integerValue, '1');
    assert.equal(d.type.stringValue, 'feeding');
    assert.equal(d.childId.stringValue, f.childId);
    assert.equal(d.createdBy.stringValue, f.papa);
    assert.equal(d.updatedBy.stringValue, f.papa);
    assert.equal(d.caregiverUid.stringValue, f.papa); // Siri は端末所有者が実施者（PWA の既定と同じ）
    assert.equal(d.revision.integerValue, '1');
    assert.equal(d.status.stringValue, 'active');
    assert.ok(d.occurredAt.timestampValue && d.createdAt.timestampValue && d.updatedAt.timestampValue);
    assert.deepEqual(d.payload.mapValue.fields, { method: { stringValue: 'formula' }, consumedMl: { integerValue: '120' } });
  });

  test('T02 同じ冪等キーの再送は 200 で増えない / T03 内容違いは 409', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const key = uuid();
    assert.equal((await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(100, key)))).status, 201);
    const again = await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(100, key)));
    assert.equal(again.status, 200);
    assert.match(again.json.message, /すでに記録済み/);
    const diff = await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(150, key)));
    assert.equal(diff.status, 409);
    assert.equal(diff.json.error.code, 'IDEMPOTENCY_CONFLICT');
    const docs = await listEvents(f);
    assert.equal(docs.length, 1);
    assert.equal(docs[0].fields.payload.mapValue.fields.consumedMl.integerValue, '100');
  });

  test('同時の再送でも 1 件だけ', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const body = milk(80);
    const rs = await Promise.all(Array.from({ length: 5 }, () => call('/v1/voice/events', post(SIRI_TOKEN_A, body))));
    assert.equal(rs.filter((r) => r.status === 201).length, 1, rs.map((r) => r.status).join(','));
    assert.ok(rs.every((r) => r.status === 201 || r.status === 200));
    assert.equal((await listEvents(f)).length, 1);
  });

  test('同じ UUID でも別の端末なら別の記録（認証主体ごとに分離）', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const key = uuid();
    assert.equal((await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(60, key)))).status, 201);
    const m = await call('/v1/voice/events', post(SIRI_TOKEN_B, milk(60, key)));
    assert.equal(m.status, 201);
    const docs = await listEvents(f);
    assert.equal(docs.length, 2);
    assert.deepEqual(docs.map((d) => d.fields.createdBy.stringValue).sort(), [f.mama, f.papa].sort());
  });

  test('T09 おむつの種類を既存の尿/便へ正規化', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const want = { wet: ['yes', 'no'], dirty: ['no', 'yes'], both: ['yes', 'yes'] } as const;
    for (const k of ['wet', 'dirty', 'both'] as const) {
      const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'diaper', details: { diaperKind: k }, idempotencyKey: uuid() }));
      assert.equal(r.status, 201);
      const doc = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${r.json.data.recordId}`);
      assert.deepEqual(doc!.data.payload, { urine: want[k][0], stool: want[k][1], changed: true });
    }
  });

  test('母乳は左右の分を秒で保存（0分の側は保存しない）、PWA の Rules 上限内', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const cases = [
      [{ leftMin: 10, rightMin: 5 }, { method: 'breast', leftSeconds: 600, rightSeconds: 300 }, '母乳、左10分、右5分を記録しました'],
      [{ leftMin: 0, rightMin: 7 }, { method: 'breast', rightSeconds: 420 }, '母乳、右7分を記録しました'],
      [{ leftMin: 120 }, { method: 'breast', leftSeconds: 7200 }, '母乳、左120分を記録しました'],
    ] as const;
    for (const [d, payload, msg] of cases) {
      const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'feeding', details: { feedingMode: 'breast', ...d }, idempotencyKey: uuid() }));
      assert.equal(r.status, 201, JSON.stringify(d));
      assert.equal(r.json.message, msg);
      const doc = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${r.json.data.recordId}`);
      assert.equal(doc!.data.type, 'feeding');
      assert.deepEqual(doc!.data.payload, payload);
    }
    for (const d of [{ leftMin: 0, rightMin: 0 }, {}, { leftMin: 121 }, { leftMin: 1.5 }, { leftMin: '十分くらい' }, { leftMin: 5, amountMl: 100 }]) {
      const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'feeding', details: { feedingMode: 'breast', ...d }, idempotencyKey: uuid() }));
      assert.equal(r.status, 400, JSON.stringify(d));
    }
    assert.equal((await listEvents(f)).length, 3);
    const last = await call('/v1/voice/last?type=feeding', { token: SIRI_TOKEN_A });
    assert.equal(last.json.data.summary, '母乳、左120分');
  });

  test('搾母乳は feeding/expressed_breast_milk、搾乳は pumping/expressedMl', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const e = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'feeding', details: { feedingMode: 'expressed_milk', amountMl: 80 }, idempotencyKey: uuid() }));
    assert.equal(e.json.message, '搾母乳80ミリを記録しました');
    const ed = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${e.json.data.recordId}`);
    assert.deepEqual(ed!.data.payload, { method: 'expressed_breast_milk', consumedMl: 80 });

    const p = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'pumping', details: { amountMl: 60 }, idempotencyKey: uuid() }));
    assert.equal(p.status, 201);
    assert.equal(p.json.message, '搾乳60ミリを記録しました');
    const pd = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${p.json.data.recordId}`);
    assert.equal(pd!.data.type, 'pumping');
    assert.deepEqual(pd!.data.payload, { expressedMl: 60 });
    assert.equal(pd!.data.sessionId, undefined);
    for (const d of [{}, { amountMl: 0 }, { amountMl: 501 }, { amountMl: 60, feedingMode: 'formula' }]) {
      assert.equal((await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'pumping', details: d, idempotencyKey: uuid() }))).status, 400, JSON.stringify(d));
    }
    const last = await call('/v1/voice/last?type=pumping', { token: SIRI_TOKEN_A });
    assert.match(last.json.message, /^最後の搾乳は、今日の.+、60ミリです。/);
    const lf = await call('/v1/voice/last?type=feeding', { token: SIRI_TOKEN_A });
    assert.equal(lf.json.data.summary, '搾母乳80ミリ'); // 搾乳は授乳の直近に含めない（PWA と同じ）
  });

  test('沐浴・吐いた: PWA と同じ payload（詳細は任意、日本語の項目名も可）', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const cases = [
      ['bath', {}, {}, '沐浴を記録しました'],
      ['bath', { bathingMode: '浴槽' }, { bathingMode: 'tub' }, '沐浴、浴槽を記録しました'],
      ['bath', { bathingMode: 'sponge' }, { bathingMode: 'sponge' }, '沐浴、スポンジを記録しました'],
      ['vomit', {}, {}, '吐いたことを記録しました'],
      ['vomit', { amount: '少し' }, { amountCategory: 'small' }, '吐いたことを記録しました。量は少量です'],
      ['vomit', { amount: 'large' }, { amountCategory: 'large' }, '吐いたことを記録しました。量は多めです'],
    ] as const;
    for (const [eventType, details, payload, msg] of cases) {
      const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType, details, idempotencyKey: uuid() }));
      assert.equal(r.status, 201, JSON.stringify(details));
      assert.equal(r.json.message, msg);
      const doc = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${r.json.data.recordId}`);
      assert.equal(doc!.data.type, eventType);
      assert.deepEqual(doc!.data.payload, payload);
    }
    for (const [eventType, details] of [['bath', { bathingMode: 'シャワー' }], ['vomit', { amount: 'medium', appearanceText: 'x' }], ['vomit', { amount: 5 }]] as const) {
      assert.equal((await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType, details, idempotencyKey: uuid() }))).status, 400, JSON.stringify(details));
    }
    const lb = await call('/v1/voice/last?type=bath', { token: SIRI_TOKEN_A });
    assert.match(lb.json.message, /^最後の沐浴は、今日の[^、]+、スポンジです。/);
    const lv = await call('/v1/voice/last?type=vomit', { token: SIRI_TOKEN_A });
    assert.match(lv.json.message, /^最後の吐いた記録は、今日の[^、]+、多めです。/);
  });

  test('Alexa（共用 Echo）は実施者未確認（caregiverUid=null）で保存', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const access = await signToken(SIGNING_KEY, { t: 'access', cid: 'alexa-home', gen: 1, exp: Math.floor(Date.now() / 1000) + 3600 });
    const r = await call('/v1/voice/events', post(access, milk(90)));
    assert.equal(r.status, 201, r.text);
    const doc = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${r.json.data.recordId}`);
    assert.equal(doc!.data.caregiverUid, null);
    assert.equal(doc!.data.createdBy, f.papa);
  });
});

describe('睡眠', () => {
  test('T10 寝た→起きた が 1 セッションになる（PWA と同じ payload）', async () => {
    const f = newFam(); await seedFamily(f);
    let t = new Date('2026-11-12T03:00:00Z');
    const call = await caller(f, undefined, () => t);
    const s = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'sleep_start', details: {}, idempotencyKey: uuid() }));
    assert.equal(s.status, 201, s.text);
    t = new Date('2026-11-12T04:30:00Z');
    const e = await call('/v1/voice/events', post(SIRI_TOKEN_B, { eventType: 'sleep_end', details: {}, idempotencyKey: uuid() }));
    assert.equal(e.status, 201, e.text);
    assert.equal(e.json.message, '起きたことを記録しました。1時間30分寝ていました');
    const start = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${s.json.data.recordId}`);
    const end = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${e.json.data.recordId}`);
    const sid = (start!.data.payload as any).sessionId;
    assert.equal(start!.data.sessionId, sid);
    assert.deepEqual(end!.data.payload, { sessionId: sid, startEventId: s.json.data.recordId });
    assert.equal(end!.data.sessionId, sid);
  });

  test('T11 睡眠中の「寝た」は 409（二重開始しない）、最初の再送は 200', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const first = { eventType: 'sleep_start', details: {}, idempotencyKey: uuid() };
    assert.equal((await call('/v1/voice/events', post(SIRI_TOKEN_A, first))).status, 201);
    const dup = await call('/v1/voice/events', post(SIRI_TOKEN_B, { eventType: 'sleep_start', details: {}, idempotencyKey: uuid() }));
    assert.equal(dup.status, 409);
    assert.equal(dup.json.error.code, 'ALREADY_SLEEPING');
    assert.equal((await call('/v1/voice/events', post(SIRI_TOKEN_A, first))).status, 200);
    assert.equal((await listEvents(f)).length, 1);
  });

  test('T12 寝ていないのに「起きた」は 409、データを書かない', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'sleep_end', details: {}, idempotencyKey: uuid() }));
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'NOT_SLEEPING');
    assert.equal((await listEvents(f)).length, 0);
  });

  test('PWA で記録した「寝た」に音声の「起きた」がつながる / 無効化された記録は無視', async () => {
    const f = newFam(); await seedFamily(f);
    const now = new Date();
    await seedEvent(f, 'pwa-start', 'sleep_start', new Date(now.getTime() - 3600_000), { sessionId: 'S-PWA' }, { sessionId: 'S-PWA' });
    await seedEvent(f, 'pwa-void', 'sleep_end', new Date(now.getTime() - 1800_000), { sessionId: 'S-PWA', startEventId: 'pwa-start' }, { sessionId: 'S-PWA', status: 'void' });
    const call = await caller(f);
    const st = await call('/v1/voice/last?type=sleep', { token: SIRI_TOKEN_A });
    assert.equal(st.status, 200);
    assert.equal(st.json.data.sleeping, true);
    const e = await call('/v1/voice/events', post(SIRI_TOKEN_A, { eventType: 'sleep_end', details: {}, idempotencyKey: uuid() }));
    assert.equal(e.status, 201);
    const end = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${e.json.data.recordId}`);
    assert.deepEqual(end!.data.payload, { sessionId: 'S-PWA', startEventId: 'pwa-start' });
  });
});

describe('直近の記録', () => {
  test('T14 記録なしは 404', async () => {
    const f = newFam(); await seedFamily(f);
    const call = await caller(f);
    for (const type of ['feeding', 'diaper', 'sleep']) {
      const r = await call(`/v1/voice/last?type=${type}`, { token: SIRI_TOKEN_A });
      assert.equal(r.status, 404);
      assert.equal(r.json.error.message, 'まだ記録がありません');
    }
    assert.equal((await call('/v1/voice/last?type=memo', { token: SIRI_TOKEN_A })).status, 400);
  });

  test('T15 複数あれば有効な最新 1 件。PWA での訂正（量の変更）も反映', async () => {
    const f = newFam(); await seedFamily(f);
    const now = new Date('2026-11-12T05:00:00Z');
    await seedEvent(f, 'old', 'feeding', new Date('2026-11-12T01:00:00Z'), { method: 'formula', consumedMl: 100 });
    await seedEvent(f, 'mid', 'feeding', new Date('2026-11-12T03:05:00Z'), { method: 'breast' });
    await seedEvent(f, 'voided', 'feeding', new Date('2026-11-12T04:00:00Z'), { method: 'formula', consumedMl: 80 }, { status: 'void' });
    await seedEvent(f, 'pump', 'pumping', new Date('2026-11-12T04:30:00Z'), { expressedMl: 50 });
    const call = await caller(f, undefined, () => now);
    const r = await call('/v1/voice/last?type=feeding', { token: SIRI_TOKEN_A });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.occurredAt, '2026-11-12T03:05:00.000Z');
    assert.equal(r.json.data.elapsedMinutes, 115);
    assert.equal(r.json.message, '最後の授乳は、今日の12時5分、母乳です。1時間55分たっています');

    // PWA の updateEvent 相当（GAS が payload を書き換える）
    const name = `projects/${PROJECT}/databases/(default)/documents/families/${f.familyId}/children/${f.childId}/events/mid`;
    const res = await fetch(`http://${HOST}/v1/${name}?updateMask.fieldPaths=payload&updateMask.fieldPaths=revision`, {
      method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { payload: { mapValue: { fields: { method: { stringValue: 'formula' }, consumedMl: { integerValue: '140' } } } }, revision: { integerValue: '2' } } }),
    });
    assert.ok(res.ok);
    const r2 = await call('/v1/voice/last?type=feeding', { token: SIRI_TOKEN_A });
    assert.equal(r2.json.data.summary, 'ミルク140ミリ');
  });

  test('おむつの直近', async () => {
    const f = newFam(); await seedFamily(f);
    await seedEvent(f, 'd1', 'diaper', new Date(Date.now() - 600_000), { urine: 'no', stool: 'yes', changed: true });
    const r = await (await caller(f))('/v1/voice/last?type=diaper', { token: SIRI_TOKEN_A });
    assert.equal(r.status, 200);
    assert.equal(r.json.data.summary, 'うんち');
  });
});

describe('家庭スコープと認可（Rules 相当の確認）', () => {
  test('T06 他家庭のトークンからはこの家庭の記録が見えず、書込みは自家庭にだけ入る', async () => {
    const f = newFam(), g = newFam();
    await seedFamily(f); await seedFamily(g);
    await seedEvent(f, 'secret', 'feeding', new Date(), { method: 'formula', consumedMl: 100 });
    const call = await caller(f, g);
    assert.equal((await call('/v1/voice/last?type=feeding', { token: SIRI_TOKEN_OTHER })).status, 404);
    assert.equal((await call('/v1/voice/events', post(SIRI_TOKEN_OTHER, milk(70)))).status, 201);
    assert.equal((await listEvents(f)).length, 1);
    assert.equal((await listEvents(g)).length, 1);
  });

  test('退出したメンバー・削除中の家族・子どもなし・アカウント削除中は 403', async () => {
    const cases: [string, (f: Fam) => Promise<void>][] = [
      ['removed', (f) => seedFamily(f, { papaStatus: 'removed' })],
      ['deleting', (f) => seedFamily(f, { familyStatus: 'deleting' })],
      ['noChild', (f) => seedFamily(f, { noChild: true })],
      ['accountDeletion', async (f) => { await seedFamily(f); await fs.createIfAbsent(`system/accountDeletion/users/${f.papa}`, { at: new Date() }, []); }],
      ['noFamily', async () => undefined],
    ];
    for (const [name, seed] of cases) {
      const f = newFam(); await seed(f);
      const call = await caller(f);
      const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(50)));
      assert.equal(r.status, 403, name);
      assert.equal((await call('/v1/voice/last?type=feeding', { token: SIRI_TOKEN_A })).status, 403, name);
      if (name !== 'noFamily' && name !== 'noChild') assert.equal((await listEvents(f)).length, 0, name);
    }
  });

  test('実施者に設定したメンバーが退出していたら「実施者未確認」で保存', async () => {
    const f = newFam(); await seedFamily(f, { mamaStatus: 'left' });
    const json = (await clientsJson(f)).replace('"id":"siri-papa"', `"id":"siri-papa","performerUid":"${f.mama}"`);
    const call = makeCaller({ VOICE_CLIENTS_JSON: json, FIREBASE_PROJECT_ID: PROJECT, FIRESTORE_EMULATOR_HOST: HOST });
    const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(40)));
    assert.equal(r.status, 201);
    const doc = await fs.get(`families/${f.familyId}/children/${f.childId}/events/${r.json.data.recordId}`);
    assert.equal(doc!.data.caregiverUid, null);
  });
});

describe('障害時', () => {
  test('T13/T16 保存先に接続できなければ 503、成功を返さない', async () => {
    const f = newFam();
    const call = makeCaller({ VOICE_CLIENTS_JSON: await clientsJson(f), FIREBASE_PROJECT_ID: PROJECT, FIRESTORE_EMULATOR_HOST: '127.0.0.1:59999' });
    const r = await call('/v1/voice/events', post(SIRI_TOKEN_A, milk(50)));
    assert.equal(r.status, 503);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.error.message, '保存先に接続できませんでした');
  });
});
