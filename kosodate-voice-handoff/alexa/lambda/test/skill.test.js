'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSkill } = require('../index');
const { idempotencyKeyFor } = require('../api');

const SKILL_ID = 'amzn1.ask.skill.00000000-0000-0000-0000-000000000000';
const config = { SKILL_ID, WORKER_BASE_URL: 'https://voice.example.workers.dev' };

function envelope({ type = 'IntentRequest', intent, slots = {}, token = 'kva.test-access-token', isNew = true, skillId = SKILL_ID, attrs = {} }) {
  const request = { type, requestId: `amzn1.echo-api.request.${Math.random()}`, timestamp: new Date().toISOString(), locale: 'ja-JP' };
  if (intent) request.intent = { name: intent, confirmationStatus: 'NONE', slots };
  const user = { userId: 'amzn1.ask.account.test', ...(token ? { accessToken: token } : {}) };
  return {
    version: '1.0',
    session: { new: isNew, sessionId: 's', application: { applicationId: skillId }, user, attributes: attrs },
    context: { System: { application: { applicationId: skillId }, user, device: { deviceId: 'd', supportedInterfaces: {} }, apiEndpoint: 'https://api.fe.amazonalexa.com' } },
    request,
  };
}
const number = (v) => ({ amountMl: { name: 'amountMl', value: v, confirmationStatus: 'NONE' } });
const diaper = (id) => ({
  diaperKind: {
    name: 'diaperKind', value: 'うんち', confirmationStatus: 'NONE',
    resolutions: { resolutionsPerAuthority: [id ? { status: { code: 'ER_SUCCESS_MATCH' }, values: [{ value: { id, name: 'x' } }] } : { status: { code: 'ER_SUCCESS_NO_MATCH' } }] },
  },
});

function fakeTransport(responses) {
  const calls = [];
  const transport = async (req) => {
    calls.push(req);
    const r = responses.shift();
    if (r instanceof Error) throw r;
    return { status: r.status, text: JSON.stringify(r.body) };
  };
  return { calls, transport };
}

async function run(env, responses = [], cfg = config) {
  const t = fakeTransport(responses);
  const res = await createSkill({ config: cfg, transport: t.transport }).create().invoke(env);
  const speech = res.response.outputSpeech ? res.response.outputSpeech.ssml : '';
  return { res, speech, calls: t.calls };
}

test('未設定（REPLACE_ME）なら通信せず、記録したと言わない', async () => {
  const { speech, calls } = await run(envelope({ intent: 'RecordFeedingIntent', slots: number('120') }), [], { SKILL_ID: 'REPLACE_ME', WORKER_BASE_URL: 'REPLACE_ME' });
  assert.equal(calls.length, 0);
  assert.match(speech, /設定がまだ完了していません/);
});

test('他スキルIDからのリクエストは SDK が拒否（通信しない）', async () => {
  const t = fakeTransport([]);
  const env = envelope({ intent: 'RecordFeedingIntent', slots: number('120'), skillId: 'amzn1.ask.skill.ffffffff-0000-0000-0000-000000000000' });
  await assert.rejects(createSkill({ config, transport: t.transport }).create().invoke(env), /skill id/i);
  assert.equal(t.calls.length, 0);
});

test('アカウント未連携なら LinkAccount カード、通信しない', async () => {
  const { res, calls } = await run(envelope({ intent: 'RecordFeedingIntent', slots: number('120'), token: null }), []);
  assert.equal(calls.length, 0);
  assert.equal(res.response.card.type, 'LinkAccount');
});

test('ミルク120 → Worker へ連携トークンと冪等キーを送り、返答を読み上げる', async () => {
  const env = envelope({ intent: 'RecordFeedingIntent', slots: number('120') });
  const { speech, calls, res } = await run(env, [{ status: 201, body: { ok: true, message: 'ミルク120ミリを記録しました', data: {} } }]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.equal(calls[0].url, 'https://voice.example.workers.dev/v1/voice/events');
  assert.equal(calls[0].headers.Authorization, 'Bearer kva.test-access-token');
  const body = JSON.parse(calls[0].body);
  assert.deepEqual(body, { eventType: 'feeding', details: { feedingMode: 'formula', amountMl: 120 }, idempotencyKey: idempotencyKeyFor(env.request.requestId) });
  assert.ok(!('householdId' in body) && !('performedBy' in body));
  assert.match(speech, /ミルク120ミリを記録しました/);
  assert.equal(res.response.shouldEndSession, true); // ワンショット
});

test('量がない・範囲外は聞き返し（ElicitSlot）、保存しない', async () => {
  for (const v of [undefined, '?', '0', '501', '12.5']) {
    const slots = v === undefined ? { amountMl: { name: 'amountMl', confirmationStatus: 'NONE' } } : number(v);
    const { res, calls } = await run(envelope({ intent: 'RecordFeedingIntent', slots }));
    assert.equal(calls.length, 0, String(v));
    assert.equal(res.response.directives[0].type, 'Dialog.ElicitSlot');
    assert.equal(res.response.directives[0].slotToElicit, 'amountMl');
  }
});

test('聞き返しは 2 回まで', async () => {
  const { speech, calls } = await run(envelope({ intent: 'RecordFeedingIntent', slots: number('0'), attrs: { elicit_amountMl: 2 }, isNew: false }));
  assert.equal(calls.length, 0);
  assert.match(speech, /記録はしていません/);
});

test('おむつ: エンティティ解決 ID を送る / 不一致は聞き返し', async () => {
  const ok = await run(envelope({ intent: 'RecordDiaperIntent', slots: diaper('dirty') }), [{ status: 201, body: { ok: true, message: 'おむつ、うんちを記録しました', data: {} } }]);
  assert.deepEqual(JSON.parse(ok.calls[0].body).details, { diaperKind: 'dirty' });
  const ng = await run(envelope({ intent: 'RecordDiaperIntent', slots: diaper(null) }));
  assert.equal(ng.calls.length, 0);
  assert.equal(ng.res.response.directives[0].slotToElicit, 'diaperKind');
});

test('起動中の会話では続けて記録できる（reprompt あり）', async () => {
  const { res, speech } = await run(envelope({ intent: 'StartSleepIntent', isNew: false }), [{ status: 201, body: { ok: true, message: '寝たことを記録しました', data: {} } }]);
  assert.match(speech, /ほかに記録はありますか/);
  assert.notEqual(res.response.shouldEndSession, true);
});

test('Worker の 409/404 は理由を読み上げ、401 は再連携カード', async () => {
  const c = await run(envelope({ intent: 'EndSleepIntent' }), [{ status: 409, body: { ok: false, error: { code: 'NOT_SLEEPING', message: '寝た記録がないため、起きたを記録できませんでした。アプリで確認してください' } } }]);
  assert.match(c.speech, /寝た記録がない/);
  const n = await run(envelope({ intent: 'GetLastDiaperIntent' }), [{ status: 404, body: { ok: false, error: { code: 'NO_RECORD', message: 'まだ記録がありません' } } }]);
  assert.match(n.speech, /まだ記録がありません/);
  assert.equal(n.calls[0].url, 'https://voice.example.workers.dev/v1/voice/last?type=diaper');
  const u = await run(envelope({ intent: 'GetLastFeedingIntent' }), [{ status: 401, body: { ok: false, error: { code: 'UNAUTHORIZED', message: 'x' } } }]);
  assert.equal(u.res.response.card.type, 'LinkAccount');
});

test('5xx/通信断は同じ冪等キーで 1 回だけ再送し、成功と偽らない', async () => {
  const r = await run(envelope({ intent: 'RecordFeedingIntent', slots: number('100') }), [{ status: 503, body: { ok: false, error: { code: 'BACKEND_UNAVAILABLE', message: '保存先に接続できませんでした' } } }, { status: 201, body: { ok: true, message: 'ミルク100ミリを記録しました', data: {} } }]);
  assert.equal(r.calls.length, 2);
  assert.equal(JSON.parse(r.calls[0].body).idempotencyKey, JSON.parse(r.calls[1].body).idempotencyKey);
  assert.match(r.speech, /記録しました/);

  const down = await run(envelope({ intent: 'RecordFeedingIntent', slots: number('100') }), [new Error('timeout'), new Error('timeout')]);
  assert.equal(down.calls.length, 2);
  assert.match(down.speech, /確認できませんでした/);
  assert.doesNotMatch(down.speech, /記録しました/);

  const fail = await run(envelope({ intent: 'GetLastFeedingIntent' }), [{ status: 500, body: {} }, { status: 500, body: {} }]);
  assert.match(fail.speech, /確認できませんでした/);
});

test('冪等キーは requestId から決まる UUID 形式', () => {
  const k = idempotencyKeyFor('amzn1.echo-api.request.abc');
  assert.match(k, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(k, idempotencyKeyFor('amzn1.echo-api.request.abc'));
  assert.notEqual(k, idempotencyKeyFor('amzn1.echo-api.request.abd'));
});

const mins = (l, r) => ({
  leftMin: { name: 'leftMin', confirmationStatus: 'NONE', ...(l === undefined ? {} : { value: l }) },
  rightMin: { name: 'rightMin', confirmationStatus: 'NONE', ...(r === undefined ? {} : { value: r }) },
});

test('母乳: 左右とも言えばそのまま送る / 片方だけなら反対側は 0 分', async () => {
  const ok = { status: 201, body: { ok: true, message: '母乳、左10分、右5分を記録しました', data: {} } };
  const a = await run(envelope({ intent: 'RecordBreastIntent', slots: mins('10', '5') }), [ok]);
  assert.deepEqual(JSON.parse(a.calls[0].body).details, { feedingMode: 'breast', leftMin: 10, rightMin: 5 });
  assert.match(a.speech, /母乳、左10分、右5分を記録しました/);
  const b = await run(envelope({ intent: 'RecordBreastIntent', slots: mins(undefined, '7') }), [ok]);
  assert.deepEqual(JSON.parse(b.calls[0].body).details, { feedingMode: 'breast', leftMin: 0, rightMin: 7 });
});

test('母乳: 時間がなければ左→右の順に聞き返す。範囲外・0分ずつは保存しない', async () => {
  const s1 = await run(envelope({ intent: 'RecordBreastIntent', slots: mins() }));
  assert.equal(s1.calls.length, 0);
  assert.equal(s1.res.response.directives[0].slotToElicit, 'leftMin');
  // 左を答えた後（聞き返し中）は右も聞く
  const s2 = await run(envelope({ intent: 'RecordBreastIntent', slots: mins('10'), isNew: false, attrs: { elicit_leftMin: 1 } }));
  assert.equal(s2.calls.length, 0);
  assert.equal(s2.res.response.directives[0].slotToElicit, 'rightMin');
  const s3 = await run(envelope({ intent: 'RecordBreastIntent', slots: mins('10', '0'), isNew: false, attrs: { elicit_leftMin: 1, elicit_rightMin: 1 } }), [{ status: 201, body: { ok: true, message: '母乳、左10分を記録しました', data: {} } }]);
  assert.deepEqual(JSON.parse(s3.calls[0].body).details, { feedingMode: 'breast', leftMin: 10, rightMin: 0 });
  assert.deepEqual(s3.res.sessionAttributes, {}); // 次の記録に聞き返し回数を持ち越さない
  const big = await run(envelope({ intent: 'RecordBreastIntent', slots: mins('121', '0') }));
  assert.equal(big.calls.length, 0);
  assert.equal(big.res.response.directives[0].slotToElicit, 'leftMin');
  const zero = await run(envelope({ intent: 'RecordBreastIntent', slots: mins('0', '0') }));
  assert.equal(zero.calls.length, 0);
  assert.match(zero.speech, /記録はしていません/);
});

test('搾母乳・搾乳は量で送る / 最後の搾乳を照会', async () => {
  const e = await run(envelope({ intent: 'RecordExpressedMilkIntent', slots: number('80') }), [{ status: 201, body: { ok: true, message: '搾母乳80ミリを記録しました', data: {} } }]);
  assert.deepEqual(JSON.parse(e.calls[0].body).details, { feedingMode: 'expressed_milk', amountMl: 80 });
  const p = await run(envelope({ intent: 'RecordPumpingIntent', slots: number('60') }), [{ status: 201, body: { ok: true, message: '搾乳60ミリを記録しました', data: {} } }]);
  const pb = JSON.parse(p.calls[0].body);
  assert.equal(pb.eventType, 'pumping');
  assert.deepEqual(pb.details, { amountMl: 60 });
  const ask = await run(envelope({ intent: 'RecordPumpingIntent', slots: { amountMl: { name: 'amountMl', confirmationStatus: 'NONE' } } }));
  assert.match(ask.speech, /何ミリ搾りましたか/);
  const last = await run(envelope({ intent: 'GetLastPumpingIntent' }), [{ status: 200, body: { ok: true, message: '最後の搾乳は…', data: {} } }]);
  assert.equal(last.calls[0].url, 'https://voice.example.workers.dev/v1/voice/last?type=pumping');
});

const resolved = (name, id) => ({
  [name]: { name, value: 'x', confirmationStatus: 'NONE', resolutions: { resolutionsPerAuthority: [{ status: { code: 'ER_SUCCESS_MATCH' }, values: [{ value: { id, name: 'x' } }] }] } },
});

test('沐浴・吐いた: 詳細があれば ID を送り、なければ聞き返さず空で送る / 照会', async () => {
  const ok = (m) => [{ status: 201, body: { ok: true, message: m, data: {} } }];
  const b1 = await run(envelope({ intent: 'RecordBathIntent', slots: resolved('bathingMode', 'tub') }), ok('沐浴、浴槽を記録しました'));
  assert.deepEqual(JSON.parse(b1.calls[0].body), { eventType: 'bath', details: { bathingMode: 'tub' }, idempotencyKey: JSON.parse(b1.calls[0].body).idempotencyKey });
  const b2 = await run(envelope({ intent: 'RecordBathIntent', slots: { bathingMode: { name: 'bathingMode', confirmationStatus: 'NONE' } } }), ok('沐浴を記録しました'));
  assert.deepEqual(JSON.parse(b2.calls[0].body).details, {});
  const v1 = await run(envelope({ intent: 'RecordVomitIntent', slots: resolved('vomitAmount', 'small') }), ok('吐いたことを記録しました。量は少量です'));
  assert.deepEqual(JSON.parse(v1.calls[0].body).details, { amount: 'small' });
  assert.match(v1.speech, /吐いたことを記録しました/);
  const v2 = await run(envelope({ intent: 'RecordVomitIntent' }), ok('吐いたことを記録しました'));
  assert.deepEqual(JSON.parse(v2.calls[0].body).details, {});
  const lb = await run(envelope({ intent: 'GetLastBathIntent' }), [{ status: 200, body: { ok: true, message: 'x', data: {} } }]);
  assert.equal(lb.calls[0].url, 'https://voice.example.workers.dev/v1/voice/last?type=bath');
  const lv = await run(envelope({ intent: 'GetLastVomitIntent' }), [{ status: 200, body: { ok: true, message: 'x', data: {} } }]);
  assert.equal(lv.calls[0].url, 'https://voice.example.workers.dev/v1/voice/last?type=vomit');
});

test('発話テキストの量・時間（100ミリ / 百二十 / 100ml / 十分 / ゼロ）を数値にして送る', async () => {
  const ok = { status: 201, body: { ok: true, message: '記録しました', data: {} } };
  for (const [v, ml] of [['100ミリ', 100], ['百二十', 120], ['100ml', 100], ['１５０ミリリットル', 150], ['八十ミリ', 80]]) {
    const { calls } = await run(envelope({ intent: 'RecordFeedingIntent', slots: number(v) }), [ok]);
    assert.equal(JSON.parse(calls[0].body).details.amountMl, ml, v);
  }
  const b = await run(envelope({ intent: 'RecordBreastIntent', slots: mins('十分', 'ゼロ') }), [ok]);
  assert.deepEqual(JSON.parse(b.calls[0].body).details, { feedingMode: 'breast', leftMin: 10, rightMin: 0 });
  const bad = await run(envelope({ intent: 'RecordFeedingIntent', slots: number('たくさん') }));
  assert.equal(bad.calls.length, 0);
  assert.equal(bad.res.response.directives[0].slotToElicit, 'amountMl');
});
