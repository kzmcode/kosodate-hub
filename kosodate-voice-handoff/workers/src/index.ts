// Kosodate Hub 音声連携 API（Cloudflare Workers Free）
// spec/openapi.yaml を実装。認証 → 認可（Firestore 上の所属確認）→ 入力検証 → 冪等な保存。
import { authorize, getLast, recordEvent } from './adapter.ts';
import { authenticate, bearerOf, requireScope } from './auth.ts';
import { type Env, firestoreConfigured, getClients } from './config.ts';
import { Firestore } from './firestore.ts';
import { getGoogleAccessToken } from './google.ts';
import { handleAuthorize, handleToken } from './oauth.ts';
import { allow } from './ratelimit.ts';
import { errorResponse, HttpError, json, readBodyLimited } from './util.ts';
import { parseLastType, parseVoiceInput } from './validate.ts';

export type { Env } from './config.ts';

const MAX_BODY = 4096;

export interface Deps {
  /** Firestore / Google への fetch（テストで差し替え） */
  fetch: typeof fetch;
  now: () => Date;
}

function firestoreFor(env: Env, deps: Deps): Firestore {
  const emu = env.FIRESTORE_EMULATOR_HOST;
  if (emu) {
    // エミュレータはローカル専用。本番で誤設定されても外部の http には送らない
    if (!/^(127\.0\.0\.1|localhost):\d{2,5}$/.test(emu)) throw new HttpError(503, 'NOT_CONFIGURED', '音声連携は設定中です');
    return new Firestore(env.FIREBASE_PROJECT_ID!, `http://${emu}`, async () => 'owner', deps.fetch);
  }
  return new Firestore(
    env.FIREBASE_PROJECT_ID!,
    'https://firestore.googleapis.com',
    () => getGoogleAccessToken(env.GOOGLE_CLIENT_EMAIL!, env.GOOGLE_PRIVATE_KEY!, deps.fetch),
    deps.fetch,
  );
}

async function handleVoice(req: Request, env: Env, deps: Deps, route: 'events' | 'last', log: Record<string, unknown>): Promise<Response> {
  if (route === 'events' && req.method !== 'POST') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '対応していない操作です', { Allow: 'POST' });
  if (route === 'last' && req.method !== 'GET') throw new HttpError(405, 'METHOD_NOT_ALLOWED', '対応していない操作です', { Allow: 'GET' });

  const token = bearerOf(req);
  try {
    getClients(env);
  } catch {
    throw new HttpError(503, 'NOT_CONFIGURED', '音声連携は設定中です');
  }
  const client = await authenticate(env, token);
  log.client = client.kind; // 個別 ID や家庭 ID はログに出さない
  requireScope(client, route === 'events' ? 'write' : 'read');
  if (!allow(`api:${client.id}`, 30, 60_000)) throw new HttpError(429, 'RATE_LIMITED', '少ししてからもう一度試してください', { 'Retry-After': '60' });
  if (!firestoreConfigured(env)) throw new HttpError(503, 'NOT_CONFIGURED', '音声連携は設定中です');

  if (route === 'events') {
    if (!(req.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
      throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'データの形式が正しくありません');
    }
    const input = parseVoiceInput(await readBodyLimited(req, MAX_BODY), req.headers.get('X-Idempotency-Key'));
    log.type = input.eventType;
    const fs = firestoreFor(env, deps);
    const ctx = await authorize(fs, client);
    const r = await recordEvent(fs, ctx, input, deps.now());
    return json(r.status, { ok: true, message: r.message, data: r.data });
  }
  const type = parseLastType(new URL(req.url).searchParams.get('type'));
  log.type = type;
  const fs = firestoreFor(env, deps);
  const ctx = await authorize(fs, client);
  const r = await getLast(fs, ctx, type, deps.now());
  return json(200, { ok: true, message: r.message, data: r.data });
}

export function createHandler(deps: Deps) {
  return async function handle(req: Request, env: Env): Promise<Response> {
    const started = Date.now();
    const requestId = crypto.randomUUID();
    const url = new URL(req.url);
    const log: Record<string, unknown> = { rid: requestId, path: url.pathname, method: req.method };
    let res: Response;
    try {
      switch (url.pathname) {
        case '/healthz':
          res = req.method === 'GET' ? json(200, { ok: true, status: 'up' }) : json(405, { ok: false, message: '対応していない操作です', error: { code: 'METHOD_NOT_ALLOWED', message: '対応していない操作です' } }, { Allow: 'GET' });
          break;
        case '/v1/voice/events':
          res = await handleVoice(req, env, deps, 'events', log);
          break;
        case '/v1/voice/last':
          res = await handleVoice(req, env, deps, 'last', log);
          break;
        case '/oauth/authorize':
          res = await handleAuthorize(req, env);
          break;
        case '/oauth/token':
          res = await handleToken(req, env);
          break;
        default:
          throw new HttpError(404, 'NOT_FOUND', '見つかりません');
      }
    } catch (e) {
      if (e instanceof HttpError) {
        log.code = e.code;
        res = errorResponse(e, requestId);
      } else {
        log.code = 'INTERNAL';
        log.err = e instanceof Error ? e.name : 'unknown'; // メッセージ本文は出さない
        res = errorResponse(new HttpError(500, 'INTERNAL', '保存できませんでした'), requestId);
      }
    }
    log.status = res.status;
    log.ms = Date.now() - started;
    console.log(JSON.stringify(log));
    return res;
  };
}

const handler = createHandler({ fetch: (input, init) => fetch(input, init), now: () => new Date() });

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handler(req, env);
  },
};
