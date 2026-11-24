// エミュレータ不要の単体・契約テスト（T04, T05, T07, T08, T17, T18, T20 ほか）
import assert from 'node:assert/strict';
import { beforeEach, describe, test } from 'node:test';
import { _resetRateLimit } from '../src/ratelimit.ts';
import { currentSleep, pairSleepEvents } from '../src/sleep.ts';
import { spokenDuration, spokenTime } from '../src/speech.ts';
import { signToken, verifyToken } from '../src/tokens.ts';
import { b64urlFromBytes } from '../src/util.ts';
import { parseVoiceInput } from '../src/validate.ts';
import { parseClients } from '../src/config.ts';
import {
  captureLogs, clientsJson, LINK_CODE, makeCaller, OAUTH_CLIENT_ID, OAUTH_CLIENT_SECRET, REDIRECT, SIGNING_KEY, SIRI_TOKEN_A,
} from './helpers.ts';

const FAM = { familyId: 'fam1', childId: 'child1', papa: 'uidPapa', mama: 'uidMama' };
const KEY = '00000000-0000-4000-8000-000000000001';
const milk = (ml: unknown = 120) => ({ eventType: 'feeding', details: { feedingMode: 'formula', amountMl: ml }, idempotencyKey: KEY });

/** Firestore 未設定の env: 認証を通過すると 503 NOT_CONFIGURED になる。fetch は呼ばれてはいけない */
async function setup(alexaPatch: Record<string, unknown> = {}) {
  const env = { VOICE_CLIENTS_JSON: await clientsJson(FAM, undefined, [], alexaPatch), TOKEN_SIGNING_KEY: SIGNING_KEY };
  let fetchCalls = 0;
  const call = makeCaller(env, { fetch: (async () => { fetchCalls++; throw new Error('must not fetch'); }) as typeof fetch });
  return { env, call, fetchCalls: () => fetchCalls };
}

beforeEach(() => _resetRateLimit());

describe('HTTP', () => {
  test('healthz は個人情報なしで 200', async () => {
    const { call } = await setup();
    const r = await call('/healthz');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, status: 'up' });
  });

  test('T04/T05 Bearer なし・偽トークン → 401、Firestore を呼ばない', async () => {
    const { call, fetchCalls } = await setup();
    for (const token of [undefined, 'kvs_wrongtoken_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', 'kva.forged.signature-xxxxxxxxxxxxxxxx']) {
      const r = await call('/v1/voice/events', { token, body: milk() });
      assert.equal(r.status, 401, String(token));
      assert.equal(r.json.error.code, 'UNAUTHORIZED');
      assert.equal(r.json.message, r.json.error.message); // ショートカットは成功・失敗とも message を読み上げる
      const g = await call('/v1/voice/last?type=feeding', { token });
      assert.equal(g.status, 401);
    }
    assert.equal(fetchCalls(), 0);
  });

  test('正しい Siri トークンは認証を通過（Firestore 未設定なので 503 で fail-closed）', async () => {
    const { call, fetchCalls } = await setup();
    const r = await call('/v1/voice/events', { token: SIRI_TOKEN_A, body: milk() });
    assert.equal(r.status, 503);
    assert.equal(r.json.error.code, 'NOT_CONFIGURED');
    assert.equal(fetchCalls(), 0);
  });

  test('T17 未対応メソッド 405 / 未知パス 404 / 形式違い 415', async () => {
    const { call } = await setup();
    assert.equal((await call('/v1/voice/events', { method: 'GET', token: SIRI_TOKEN_A })).status, 405);
    assert.equal((await call('/v1/voice/last', { method: 'DELETE', token: SIRI_TOKEN_A })).status, 405);
    assert.equal((await call('/v1/other')).status, 404);
    const env = { VOICE_CLIENTS_JSON: await clientsJson(FAM), FIREBASE_PROJECT_ID: 'demo-x', FIRESTORE_EMULATOR_HOST: '127.0.0.1:1' };
    const c2 = makeCaller(env);
    const r = await c2('/v1/voice/events', { token: SIRI_TOKEN_A, rawBody: 'x', headers: { 'Content-Type': 'text/plain' } });
    assert.equal(r.status, 415);
  });

  test('T17 巨大ボディ 413 / 不正 JSON 400', async () => {
    const env = { VOICE_CLIENTS_JSON: await clientsJson(FAM), FIREBASE_PROJECT_ID: 'demo-x', FIRESTORE_EMULATOR_HOST: '127.0.0.1:1' };
    const call = makeCaller(env);
    const big = await call('/v1/voice/events', { token: SIRI_TOKEN_A, rawBody: 'x'.repeat(5000), headers: { 'Content-Type': 'application/json' } });
    assert.equal(big.status, 413);
    const bad = await call('/v1/voice/events', { token: SIRI_TOKEN_A, rawBody: '{', headers: { 'Content-Type': 'application/json' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error.code, 'INVALID_JSON');
  });

  test('VOICE_CLIENTS_JSON が壊れていたら 503（fail-closed）', async () => {
    const call = makeCaller({ VOICE_CLIENTS_JSON: '{not json' });
    const r = await call('/v1/voice/events', { token: SIRI_TOKEN_A, body: milk() });
    assert.equal(r.status, 503);
  });

  test('T20 disabled にしたトークンは即 401', async () => {
    const env = { VOICE_CLIENTS_JSON: (await clientsJson(FAM)).replace('"id":"siri-papa"', '"id":"siri-papa","disabled":true') };
    const r = await makeCaller(env)('/v1/voice/events', { token: SIRI_TOKEN_A, body: milk() });
    assert.equal(r.status, 401);
  });

  test('scope が read のみなら書込みは 403', async () => {
    const env = { VOICE_CLIENTS_JSON: (await clientsJson(FAM)).replace('"id":"siri-papa"', '"id":"siri-papa","scopes":["read"]') };
    const r = await makeCaller(env)('/v1/voice/events', { token: SIRI_TOKEN_A, body: milk() });
    assert.equal(r.status, 403);
  });

  test('連打は 429', async () => {
    const { call } = await setup();
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await call('/v1/voice/last?type=feeding', { token: SIRI_TOKEN_A })).status;
    assert.equal(last, 429);
  });

  test('T18 ログにトークン・家庭ID・uid が出ない', async () => {
    const { call } = await setup();
    const cap = captureLogs();
    try {
      await call('/v1/voice/events', { token: SIRI_TOKEN_A, body: milk() });
      await call('/v1/voice/events', { token: 'kvs_wrongtoken_XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX', body: milk() });
    } finally { cap.restore(); }
    const all = cap.lines.join('\n');
    assert.ok(cap.lines.length >= 2);
    for (const s of [SIRI_TOKEN_A, 'kvs_wrongtoken', FAM.familyId, FAM.childId, FAM.papa, 'siri-papa']) assert.ok(!all.includes(s), s);
  });
});

describe('入力検証', () => {
  test('ミルク: 正常', () => {
    const v = parseVoiceInput(JSON.stringify(milk(120)), null);
    assert.deepEqual(v.details, { feedingMode: 'formula', amountMl: 120 });
  });
  test('T08 量: 省略・0・負数・読めない文字列・小数・大きすぎ → 400', () => {
    for (const ml of [undefined, 0, -10, 'たくさん', '-10', 12.5, 501, 1e9, null]) {
      const b = milk(ml) as any;
      if (ml === undefined) delete b.details.amountMl;
      assert.throws(() => parseVoiceInput(JSON.stringify(b), null), (e: any) => e.status === 400, String(ml));
    }
    assert.equal((parseVoiceInput(JSON.stringify(milk(500)), null).details as any).amountMl, 500);
  });
  test('T07 householdId / childId / actor / source を本文に含めたら 400', () => {
    for (const k of ['householdId', 'childId', 'recordedBy', 'performedBy', 'source', 'actor']) {
      assert.throws(() => parseVoiceInput(JSON.stringify({ ...milk(), [k]: 'x' }), null), (e: any) => e.code === 'UNKNOWN_FIELD', k);
    }
    assert.throws(() => parseVoiceInput(JSON.stringify({ ...milk(), details: { feedingMode: 'formula', amountMl: 1, childId: 'x' } }), null));
  });
  test('冪等キー: UUID 以外・ヘッダー不一致 → 400', () => {
    assert.throws(() => parseVoiceInput(JSON.stringify({ ...milk(), idempotencyKey: 'abc' }), null));
    assert.throws(() => parseVoiceInput(JSON.stringify(milk()), '00000000-0000-4000-8000-000000000999'));
    assert.ok(parseVoiceInput(JSON.stringify(milk()), KEY.toUpperCase()));
    // Siri ショートカットで作るキー（日付+乱数、SHORTCUT_BUILD_GUIDE.md 1章）
    assert.ok(parseVoiceInput(JSON.stringify({ ...milk(), idempotencyKey: '20261112-1430-4123-8456-123456789012' }), null));
    // ショートカットで作る日付＋乱数の文字列（UUID 形式でなくてよい）
    for (const k of ['2026/11/17 18:05:33-583920', '2026年11月17日 18:05-5.8392e+11']) assert.ok(parseVoiceInput(JSON.stringify({ ...milk(), idempotencyKey: k }), null), k);
    for (const k of ['1234567', 'x'.repeat(129), 'abcdefgh\n', 123]) assert.throws(() => parseVoiceInput(JSON.stringify({ ...milk(), idempotencyKey: k }), null), String(k));
  });
  test('おむつ・睡眠・種別', () => {
    assert.ok(parseVoiceInput(JSON.stringify({ eventType: 'diaper', details: { diaperKind: 'both' }, idempotencyKey: KEY }), null));
    assert.throws(() => parseVoiceInput(JSON.stringify({ eventType: 'diaper', details: { diaperKind: 'x' }, idempotencyKey: KEY }), null));
    assert.throws(() => parseVoiceInput(JSON.stringify({ eventType: 'sleep_start', details: { at: 1 }, idempotencyKey: KEY }), null));
    assert.throws(() => parseVoiceInput(JSON.stringify({ eventType: 'medication_taken', details: {}, idempotencyKey: KEY }), null));
  });
  test('設定: 不正な ID はパス注入にならないよう拒否', () => {
    assert.throws(() => parseClients(JSON.stringify({ clients: [{ id: 'a', kind: 'siri', tokenSha256: 'a'.repeat(64), familyId: '../x', childId: 'c', recorderUid: 'u' }] })));
    assert.throws(() => parseClients(JSON.stringify({ clients: [{ id: 'a', kind: 'siri', tokenSha256: 'short', familyId: 'f', childId: 'c', recorderUid: 'u' }] })));
  });
});

describe('睡眠の対応付け（PWA と同じ規則）', () => {
  const t = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 12, h, m));
  test('寝た→起きた で closed、最後が寝たなら睡眠中', () => {
    const evs = [
      { id: 's1', type: 'sleep_start', occurredAt: t(1), sessionId: 'S1' },
      { id: 'e1', type: 'sleep_end', occurredAt: t(2), sessionId: 'S1' },
      { id: 's2', type: 'sleep_start', occurredAt: t(3), sessionId: 'S2' },
    ];
    assert.deepEqual(pairSleepEvents(evs).map((p) => p.state), ['closed', 'open']);
    const c = currentSleep(evs);
    assert.equal(c.kind, 'sleeping');
    assert.equal(c.kind === 'sleeping' && c.startEventId, 's2');
  });
  test('30分以内の二重「寝た」は1件扱い、sessionId に依存しない', () => {
    const evs = [
      { id: 's1', type: 'sleep_start', occurredAt: t(1), sessionId: 'A' },
      { id: 's2', type: 'sleep_start', occurredAt: t(1, 20), sessionId: 'B' },
      { id: 'e1', type: 'sleep_end', occurredAt: t(2), sessionId: 'B' },
    ];
    assert.deepEqual(pairSleepEvents(evs).map((p) => p.state), ['closed']);
    assert.deepEqual(currentSleep(evs), { kind: 'awake', lastWake: t(2) });
  });
  test('同時刻の 起きた と 寝た は 起きた を先に読む', () => {
    const evs = [
      { id: 's1', type: 'sleep_start', occurredAt: t(1) },
      { id: 's2', type: 'sleep_start', occurredAt: t(2) },
      { id: 'e1', type: 'sleep_end', occurredAt: t(2) },
    ];
    assert.equal(currentSleep(evs).kind, 'sleeping');
  });
});

describe('読み上げ', () => {
  test('JST の今日/昨日/日付', () => {
    const now = new Date('2026-11-12T05:00:00Z'); // JST 14:00
    assert.equal(spokenTime(new Date('2026-11-12T03:05:00Z'), now), '今日の12時5分');
    assert.equal(spokenTime(new Date('2026-11-11T14:40:00Z'), now), '昨日の23時40分');
    assert.equal(spokenTime(new Date('2026-11-11T15:00:00Z'), now), '今日の0時'); // JST 日付境界
    assert.equal(spokenTime(new Date('2026-11-09T23:00:00Z'), now), '11月10日の8時');
    assert.equal(spokenDuration(5), '5分');
    assert.equal(spokenDuration(130), '2時間10分');
    assert.equal(spokenDuration(60 * 27), '1日と3時間');
  });
});

describe('署名付きトークン', () => {
  test('改ざん・種別違い・期限切れを拒否', async () => {
    const now = 1_800_000_000;
    const a = await signToken(SIGNING_KEY, { t: 'access', cid: 'c', gen: 1, exp: now + 10 });
    assert.ok(await verifyToken(SIGNING_KEY, a, 'access', now));
    assert.equal(await verifyToken(SIGNING_KEY, a, 'refresh', now), null);
    assert.equal(await verifyToken(SIGNING_KEY, a, 'access', now + 11), null);
    assert.equal(await verifyToken('other-key-other-key-other-key-0000', a, 'access', now), null);
    const [p, body, sig] = a.split('.');
    const forged = `${p}.${Buffer.from(JSON.stringify({ t: 'access', cid: 'x', gen: 1, exp: now + 10, n: 'n' })).toString('base64url')}.${sig}`;
    assert.equal(await verifyToken(SIGNING_KEY, forged, 'access', now), null);
    assert.ok(body);
  });
});

describe('Alexa アカウントリンク（OAuth2 + PKCE）', () => {
  const verifier = 'v'.repeat(50);
  const challenge = () => crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)).then((d) => b64urlFromBytes(new Uint8Array(d)));
  const form = (o: Record<string, string>) => ({ rawBody: new URLSearchParams(o).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  const basic = { Authorization: `Basic ${btoa(`${OAUTH_CLIENT_ID}:${OAUTH_CLIENT_SECRET}`)}` };

  async function link(call: ReturnType<typeof makeCaller>) {
    const cc = await challenge();
    const q = { response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: REDIRECT, state: 'st-1', code_challenge: cc, code_challenge_method: 'S256' };
    const page = await call(`/oauth/authorize?${new URLSearchParams(q)}`);
    assert.equal(page.status, 200);
    assert.match(page.text, /連携コード/);
    assert.match(page.headers.get('Content-Security-Policy') ?? '', /default-src 'none'/);
    const wrong = await call('/oauth/authorize', { method: 'POST', ...form({ ...q, link_code: 'WRONG-CODE' }) });
    assert.equal(wrong.status, 400);
    assert.match(wrong.text, /正しくありません/);
    const ok = await call('/oauth/authorize', { method: 'POST', ...form({ ...q, link_code: LINK_CODE.toLowerCase() }) });
    assert.equal(ok.status, 302);
    const loc = new URL(ok.headers.get('Location')!);
    assert.equal(`${loc.origin}${loc.pathname}`, REDIRECT);
    assert.equal(loc.searchParams.get('state'), 'st-1');
    return loc.searchParams.get('code')!;
  }

  test('未登録の redirect_uri にはリダイレクトしない', async () => {
    const { call } = await setup();
    const r = await call(`/oauth/authorize?${new URLSearchParams({ response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: 'https://evil.example/cb', state: 's' })}`);
    assert.equal(r.status, 400);
    assert.equal(r.headers.get('Location'), null);
  });

  test('コード交換 → アクセストークンで API 認証 → リフレッシュ → generation で失効', async () => {
    const { call, env } = await setup();
    const code = await link(call);
    // PKCE 不一致・クライアント秘密違い
    assert.equal((await call('/oauth/token', { method: 'POST', ...form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: 'w'.repeat(50) }), headers: { ...form({}).headers, ...basic } })).status, 400);
    assert.equal((await call('/oauth/token', { method: 'POST', ...form({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier, client_id: OAUTH_CLIENT_ID, client_secret: 'nope' }) })).status, 401);

    const tok = await call('/oauth/token', { method: 'POST', rawBody: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, code_verifier: verifier }).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...basic } });
    assert.equal(tok.status, 200, tok.text);
    assert.equal(tok.json.token_type, 'Bearer');
    assert.ok(tok.json.expires_in >= 3600);
    const { access_token, refresh_token } = tok.json;

    // アクセストークンは認証を通る（Firestore 未設定のため 503）。リフレッシュトークンは API に使えない
    assert.equal((await call('/v1/voice/last?type=feeding', { token: access_token })).status, 503);
    assert.equal((await call('/v1/voice/last?type=feeding', { token: refresh_token })).status, 401);

    const ref = await call('/oauth/token', { method: 'POST', ...form({ grant_type: 'refresh_token', refresh_token, client_id: OAUTH_CLIENT_ID, client_secret: OAUTH_CLIENT_SECRET }) });
    assert.equal(ref.status, 200);
    assert.ok(ref.json.access_token);

    // generation を上げると全トークン失効（T20）
    const revoked = makeCaller({ ...env, VOICE_CLIENTS_JSON: await clientsJson(FAM, undefined, [], { generation: 2 }) });
    assert.equal((await revoked('/v1/voice/last?type=feeding', { token: access_token })).status, 401);
    const r2 = await revoked('/oauth/token', { method: 'POST', ...form({ grant_type: 'refresh_token', refresh_token, client_id: OAUTH_CLIENT_ID, client_secret: OAUTH_CLIENT_SECRET }) });
    assert.equal(r2.status, 400);
    assert.equal(r2.json.error, 'invalid_grant');
  });

  test('連携コードの総当たりは制限される', async () => {
    const { call } = await setup();
    const q = { response_type: 'code', client_id: OAUTH_CLIENT_ID, redirect_uri: REDIRECT, state: 's' };
    let last = '';
    for (let i = 0; i < 12; i++) last = (await call('/oauth/authorize', { method: 'POST', ...form({ ...q, link_code: `BAD${i}` }) })).text;
    assert.match(last, /試行回数が多すぎます/);
  });
});

describe('サービスアカウント認証', () => {
  test('RS256 JWT が公開鍵で検証でき、アクセストークンを再利用する（\\n エスケープ形式の鍵も可）', async () => {
    const { signServiceAccountJwt, getGoogleAccessToken, _resetGoogleCache } = await import('../src/google.ts');
    const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64');
    const pem = `-----BEGIN PRIVATE KEY-----\\n${der.match(/.{1,64}/g)!.join('\\n')}\\n-----END PRIVATE KEY-----\\n`;
    _resetGoogleCache();
    const jwt = await signServiceAccountJwt('w@p.iam.gserviceaccount.com', pem, 1000);
    const [h, c, s] = jwt.split('.');
    assert.ok(await crypto.subtle.verify('RSASSA-PKCS1-v1_5', kp.publicKey, Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${c}`)));
    const claims = JSON.parse(Buffer.from(c, 'base64url').toString());
    assert.equal(claims.scope, 'https://www.googleapis.com/auth/datastore');
    let calls = 0;
    const fake = (async () => { calls++; return new Response(JSON.stringify({ access_token: 'ya29.x', expires_in: 3600 })); }) as typeof fetch;
    assert.equal(await getGoogleAccessToken('w@p.iam.gserviceaccount.com', pem, fake), 'ya29.x');
    assert.equal(await getGoogleAccessToken('w@p.iam.gserviceaccount.com', pem, fake), 'ya29.x');
    assert.equal(calls, 1);
    _resetGoogleCache();
    const deny = (async () => new Response('{}', { status: 400 })) as typeof fetch;
    await assert.rejects(getGoogleAccessToken('w@p.iam.gserviceaccount.com', pem, deny), (e: any) => e.status === 503);
    _resetGoogleCache();
  });
});

test('bearerOf: 手入力の揺れは許容し、トークン本体は変えない', async () => {
  const { bearerOf } = await import('../src/auth.ts');
  const tok = 'kvs_testtoken_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  const of = (v: string) => bearerOf(new Request('https://x/', { headers: { Authorization: v } }));
  for (const v of [`Bearer ${tok}`, `bearer ${tok}`, `Bearer  ${tok} `, `BEARER\t${tok}`]) assert.equal(of(v), tok, JSON.stringify(v));
  for (const v of [tok, `Bearer`, `Bearer ${tok}x y`, `Basic ${tok}`, `Bearer ${tok.slice(0, 10)}`]) assert.throws(() => of(v), JSON.stringify(v));
});

test('母乳の分: 「10分」「１０ふん」「十五分」「百二十分」などのテキストも受け付ける', async () => {
  const { parseVoiceInput } = await import('../src/validate.ts');
  const parse = (leftMin: unknown, rightMin: unknown = 0) =>
    parseVoiceInput(JSON.stringify({ eventType: 'feeding', details: { feedingMode: 'breast', leftMin, rightMin }, idempotencyKey: 'key-12345678' }), null).details;
  const ok: [unknown, number][] = [['10分', 10], ['１０ふん', 10], [' 7 ', 7], ['十五分', 15], ['十分', 10], ['百二十分', 120], ['二十', 20], ['5ぷん', 5], [12, 12]];
  for (const [v, want] of ok) assert.equal((parse(v) as { leftMin: number }).leftMin, want, String(v));
  assert.equal((parse('', '8分') as { leftMin: number; rightMin: number }).rightMin, 8);
  for (const v of ['十分くらい', '1.5分', '121分', '百二十一', '一二', 'abc', '-5']) assert.throws(() => parse(v), String(v));
});

test('量: 「120ミリ」「１２０ミリリットル」「120ml」「百二十ミリ」などのテキストも受け付ける（ミルク・搾母乳・搾乳）', async () => {
  const { parseVoiceInput } = await import('../src/validate.ts');
  const body = (eventType: string, details: Record<string, unknown>) => JSON.stringify({ eventType, details, idempotencyKey: 'key-12345678' });
  const ok: [unknown, number][] = [['120ミリ', 120], ['１２０ミリリットル', 120], ['120ml', 120], ['120 mL', 120], ['80cc', 80], ['百二十ミリ', 120], ['五十', 50], ['60', 60], [60, 60]];
  for (const [v, want] of ok) {
    assert.equal((parseVoiceInput(body('feeding', { feedingMode: 'formula', amountMl: v }), null).details as { amountMl: number }).amountMl, want, String(v));
    assert.equal((parseVoiceInput(body('pumping', { amountMl: v }), null).details as { amountMl: number }).amountMl, want, String(v));
  }
  assert.equal((parseVoiceInput(body('feeding', { feedingMode: 'expressed_milk', amountMl: '80ミリ' }), null).details as { amountMl: number }).amountMl, 80);
  for (const v of ['', '0ミリ', '501ミリ', '120ミリくらい', '1.5ミリ', '120分']) assert.throws(() => parseVoiceInput(body('feeding', { feedingMode: 'formula', amountMl: v }), null), String(v));
});

test('Siri の音声入力: 文末の「。」などを外す・ゼロ/なし・おむつの日本語メニュー名', async () => {
  const { parseVoiceInput } = await import('../src/validate.ts');
  const body = (eventType: string, details: Record<string, unknown>) => JSON.stringify({ eventType, details, idempotencyKey: 'key-12345678' });
  const ml = (v: unknown) => (parseVoiceInput(body('feeding', { feedingMode: 'formula', amountMl: v }), null).details as { amountMl: number }).amountMl;
  for (const [v, want] of [['120ミリ。', 120], ['120ml.', 120], ['80cc。', 80], ['百二十。', 120], ['60、', 60]] as const) assert.equal(ml(v), want, v);
  for (const v of ['なし', '120ミリくらい。', '1.5。']) assert.throws(() => ml(v), v);
  const breast = (l: unknown, r: unknown) => parseVoiceInput(body('feeding', { feedingMode: 'breast', leftMin: l, rightMin: r }), null).details;
  assert.deepEqual(breast('10分。', 'ゼロ'), { feedingMode: 'breast', leftMin: 10, rightMin: 0 });
  assert.deepEqual(breast('なし', '5分間。'), { feedingMode: 'breast', leftMin: 0, rightMin: 5 });
  const diaper = (k: unknown) => (parseVoiceInput(body('diaper', { diaperKind: k }), null).details as { diaperKind: string }).diaperKind;
  for (const [v, want] of [['wet', 'wet'], ['おしっこ', 'wet'], ['うんち。', 'dirty'], ['両方', 'both'], ['dirty', 'dirty']] as const) assert.equal(diaper(v), want, v);
  for (const v of ['', 'おなら', undefined]) assert.throws(() => diaper(v), String(v));
  assert.deepEqual(parseVoiceInput(body('bath', { bathingMode: '浴槽。' }), null).details, { bathingMode: 'tub' });
});

test('おむつ: Siri の「入力を要求」への自由な答えを読む。打ち消しや読めない答えは保存しない', async () => {
  const { parseVoiceInput } = await import('../src/validate.ts');
  const diaper = (k: unknown) => (parseVoiceInput(JSON.stringify({ eventType: 'diaper', details: { diaperKind: k }, idempotencyKey: 'key-12345678' }), null).details as { diaperKind: string }).diaperKind;
  const ok: [string, string][] = [['おしっこです。', 'wet'], ['オシッコ', 'wet'], ['しっこ', 'wet'], ['ウンチです', 'dirty'], ['うんこ', 'dirty'], ['どっちも', 'both'], ['うんちとおしっこ', 'both'], ['おしっこもうんちも', 'both'], ['both', 'both']];
  for (const [v, want] of ok) assert.equal(diaper(v), want, v);
  for (const v of ['うんちはない', 'おしっこじゃなくてうんち', 'おなら', '', 1]) assert.throws(() => diaper(v), String(v));
});
