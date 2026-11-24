// Alexa アカウントリンク用 OAuth2 認可サーバー（Authorization Code Grant + PKCE）
// Alexa-hosted 側に秘密を置かずに済ませるための仕組み。状態は署名付きトークンに閉じ込め、KV 等を使わない。
import { type AlexaClient, type Env, getClients, signingKey } from './config.ts';
import { allow } from './ratelimit.ts';
import { signToken, verifyToken } from './tokens.ts';
import { b64urlFromBytes, readBodyLimited, SECURITY_HEADERS, sha256Hex, timingSafeEqual } from './util.ts';

const CODE_TTL_SEC = 120;
export const ACCESS_TTL_SEC = 3600; // Alexa の要件: expires_in >= 3600
const CC_RE = /^[A-Za-z0-9._~-]{43,128}$/;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** 入力しやすいよう大文字化し、空白とハイフンを除く */
export const normalizeLinkCode = (s: string) => s.toUpperCase().replace(/[\s-]/g, '');

interface AuthParams {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge?: string;
  codeChallengeMethod?: 'S256' | 'plain';
}

function htmlPage(status: number, body: string): Response {
  const page = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kosodate Hub と Alexa の連携</title>
<style>body{font-family:system-ui,sans-serif;max-width:28rem;margin:2rem auto;padding:0 1rem;line-height:1.6;color:#222;background:#fff}
input,button{font-size:1.1rem;width:100%;box-sizing:border-box;padding:.7rem;margin:.4rem 0}button{background:#2f6f5e;color:#fff;border:0;border-radius:.5rem}
.err{color:#b00020}.note{font-size:.9rem;color:#555}</style></head><body>${body}</body></html>`;
  return new Response(page, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      ...SECURITY_HEADERS,
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'; base-uri 'none'",
      'X-Frame-Options': 'DENY',
    },
  });
}

const errorPage = (msg: string) => htmlPage(400, `<h1>連携できません</h1><p class="err">${esc(msg)}</p>`);

function candidates(env: Env, clientId: string): AlexaClient[] {
  return getClients(env).filter((c): c is AlexaClient => c.kind === 'alexa' && !c.disabled && c.oauthClientId === clientId);
}

function parseAuthParams(env: Env, p: URLSearchParams): AuthParams | string {
  if (p.get('response_type') !== 'code') return 'response_type が正しくありません。';
  const clientId = p.get('client_id') ?? '';
  const redirectUri = p.get('redirect_uri') ?? '';
  const state = p.get('state') ?? '';
  if (state.length > 2048) return 'state が長すぎます。';
  // redirect_uri は登録済みの完全一致のみ（オープンリダイレクト防止）
  if (!candidates(env, clientId).some((c) => c.redirectUris.includes(redirectUri))) return '連携元の設定が一致しません。';
  const cc = p.get('code_challenge') ?? undefined;
  let ccm = (p.get('code_challenge_method') ?? undefined) as AuthParams['codeChallengeMethod'];
  if (cc !== undefined) {
    if (!CC_RE.test(cc)) return 'code_challenge が正しくありません。';
    ccm = ccm ?? 'plain';
    if (ccm !== 'S256' && ccm !== 'plain') return 'code_challenge_method が正しくありません。';
  } else if (ccm !== undefined) return 'code_challenge がありません。';
  return { clientId, redirectUri, state, codeChallenge: cc, codeChallengeMethod: cc ? ccm : undefined };
}

function form(a: AuthParams, error?: string): Response {
  const hidden = (n: string, v?: string) => (v === undefined ? '' : `<input type="hidden" name="${n}" value="${esc(v)}">`);
  return htmlPage(error ? 400 : 200, `<h1>Alexa と連携</h1>
<p>Kosodate Hub の音声連携用に発行した<strong>連携コード</strong>を入力してください。</p>
${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="/oauth/authorize" autocomplete="off">
${hidden('response_type', 'code')}${hidden('client_id', a.clientId)}${hidden('redirect_uri', a.redirectUri)}${hidden('state', a.state)}
${hidden('code_challenge', a.codeChallenge)}${hidden('code_challenge_method', a.codeChallengeMethod)}
<label for="lc">連携コード</label><input id="lc" name="link_code" required maxlength="64" autocapitalize="characters" spellcheck="false">
<button type="submit">連携する</button></form>
<p class="note">共用の Echo で使うため、記録の「実施者」は未確認として保存されます。</p>`);
}

export async function handleAuthorize(req: Request, env: Env): Promise<Response> {
  if (!signingKey(env)) return errorPage('サーバーの設定が完了していません。');
  if (req.method === 'GET') {
    const a = parseAuthParams(env, new URL(req.url).searchParams);
    return typeof a === 'string' ? errorPage(a) : form(a);
  }
  if (req.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, POST', ...SECURITY_HEADERS } });
  if (!(req.headers.get('Content-Type') ?? '').startsWith('application/x-www-form-urlencoded')) return errorPage('送信形式が正しくありません。');
  const p = new URLSearchParams(await readBodyLimited(req, 8192));
  const a = parseAuthParams(env, p);
  if (typeof a === 'string') return errorPage(a);

  const ip = req.headers.get('CF-Connecting-IP') ?? 'unknown';
  if (!allow(`link-ip:${ip}`, 10, 10 * 60_000) || !allow(`link-client:${a.clientId}`, 30, 10 * 60_000)) {
    return form(a, '試行回数が多すぎます。しばらくしてからやり直してください。');
  }
  const h = await sha256Hex(normalizeLinkCode(p.get('link_code') ?? ''));
  let client: AlexaClient | undefined;
  for (const c of candidates(env, a.clientId)) if (timingSafeEqual(c.linkCodeSha256, h) && c.redirectUris.includes(a.redirectUri)) client = c;
  if (!client) return form(a, '連携コードが正しくありません。');

  const code = await signToken(signingKey(env)!, {
    t: 'code', cid: client.id, gen: client.generation, exp: Math.floor(Date.now() / 1000) + CODE_TTL_SEC,
    ru: a.redirectUri, cc: a.codeChallenge, ccm: a.codeChallengeMethod,
  });
  const to = new URL(a.redirectUri);
  to.searchParams.set('state', a.state);
  to.searchParams.set('code', code);
  return new Response(null, { status: 302, headers: { Location: to.toString(), ...SECURITY_HEADERS } });
}

function oauthError(status: number, error: string, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, Pragma: 'no-cache', ...extra },
  });
}

function clientCredentials(req: Request, p: URLSearchParams): { id: string; secret: string } | null {
  const h = req.headers.get('Authorization');
  if (h?.startsWith('Basic ')) {
    try {
      const dec = atob(h.slice(6).trim());
      const i = dec.indexOf(':');
      if (i < 0) return null;
      return { id: decodeURIComponent(dec.slice(0, i)), secret: decodeURIComponent(dec.slice(i + 1)) };
    } catch {
      return null;
    }
  }
  const id = p.get('client_id'), secret = p.get('client_secret');
  return id && secret ? { id, secret } : null;
}

async function pkceOk(c: { cc?: string; ccm?: string }, verifier: string | null): Promise<boolean> {
  if (!c.cc) return true;
  if (!verifier || !CC_RE.test(verifier)) return false;
  if (c.ccm === 'plain') return timingSafeEqual(verifier, c.cc);
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return timingSafeEqual(b64urlFromBytes(d), c.cc);
}

export async function handleToken(req: Request, env: Env): Promise<Response> {
  if (req.method !== 'POST') return oauthError(405, 'invalid_request', { Allow: 'POST' });
  const key = signingKey(env);
  if (!key) return oauthError(503, 'temporarily_unavailable');
  if (!(req.headers.get('Content-Type') ?? '').startsWith('application/x-www-form-urlencoded')) return oauthError(400, 'invalid_request');
  const p = new URLSearchParams(await readBodyLimited(req, 8192));
  const cred = clientCredentials(req, p);
  if (!cred) return oauthError(401, 'invalid_client', { 'WWW-Authenticate': 'Basic' });
  if (!allow(`token:${cred.id}`, 60, 60_000)) return oauthError(429, 'slow_down');
  const sh = await sha256Hex(cred.secret);
  const authed = candidates(env, cred.id).filter((c) => timingSafeEqual(c.oauthClientSecretSha256, sh));
  if (authed.length === 0) return oauthError(401, 'invalid_client', { 'WWW-Authenticate': 'Basic' });

  const now = Math.floor(Date.now() / 1000);
  const grant = p.get('grant_type');
  let client: AlexaClient | undefined;
  let refresh: string;
  if (grant === 'authorization_code') {
    const c = await verifyToken(key, p.get('code') ?? '', 'code', now);
    client = c ? authed.find((x) => x.id === c.cid && x.generation === c.gen) : undefined;
    if (!c || !client || c.ru !== p.get('redirect_uri') || !(await pkceOk(c, p.get('code_verifier')))) return oauthError(400, 'invalid_grant');
    refresh = await signToken(key, { t: 'refresh', cid: client.id, gen: client.generation });
  } else if (grant === 'refresh_token') {
    refresh = p.get('refresh_token') ?? '';
    const c = await verifyToken(key, refresh, 'refresh', now);
    client = c ? authed.find((x) => x.id === c.cid && x.generation === c.gen) : undefined;
    // invalid_grant を返すと Alexa は連携を解除する（失効させた場合のみ起きる）
    if (!client) return oauthError(400, 'invalid_grant');
  } else {
    return oauthError(400, 'unsupported_grant_type');
  }
  const access = await signToken(key, { t: 'access', cid: client.id, gen: client.generation, exp: now + ACCESS_TTL_SEC });
  return new Response(JSON.stringify({ access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_SEC, refresh_token: refresh }), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...SECURITY_HEADERS, Pragma: 'no-cache' },
  });
}
