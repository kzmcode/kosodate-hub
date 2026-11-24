import { createHandler, type Env } from '../src/index.ts';
import { sha256Hex } from '../src/util.ts';

export const SIRI_TOKEN_A = 'kvs_testtoken_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export const SIRI_TOKEN_B = 'kvs_testtoken_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
export const SIRI_TOKEN_OTHER = 'kvs_testtoken_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
export const LINK_CODE = 'ABCD-EFGH-JKLM-NPQR-STUV';
export const OAUTH_CLIENT_ID = 'alexa-kosodate-test';
export const OAUTH_CLIENT_SECRET = 'test-client-secret-0123456789abcdef';
export const REDIRECT = 'https://alexa.amazon.co.jp/api/skill/link/TESTVENDOR';
export const SIGNING_KEY = 'test-signing-key-0123456789abcdef0123456789';

export interface Fam { familyId: string; childId: string; papa: string; mama: string }

export async function clientsJson(f: Fam, other?: Fam, extra: Record<string, unknown>[] = [], alexaPatch: Record<string, unknown> = {}): Promise<string> {
  const clients: Record<string, unknown>[] = [
    { id: 'siri-papa', kind: 'siri', tokenSha256: await sha256Hex(SIRI_TOKEN_A), familyId: f.familyId, childId: f.childId, recorderUid: f.papa },
    { id: 'siri-mama', kind: 'siri', tokenSha256: await sha256Hex(SIRI_TOKEN_B), familyId: f.familyId, childId: f.childId, recorderUid: f.mama },
    {
      id: 'alexa-home', kind: 'alexa', familyId: f.familyId, childId: f.childId, recorderUid: f.papa, performerUid: null,
      linkCodeSha256: await sha256Hex(LINK_CODE.replace(/-/g, '')), oauthClientId: OAUTH_CLIENT_ID,
      oauthClientSecretSha256: await sha256Hex(OAUTH_CLIENT_SECRET), redirectUris: [REDIRECT], generation: 1, ...alexaPatch,
    },
    ...extra,
  ];
  if (other) {
    clients.push({ id: 'siri-other', kind: 'siri', tokenSha256: await sha256Hex(SIRI_TOKEN_OTHER), familyId: other.familyId, childId: other.childId, recorderUid: other.papa });
  }
  return JSON.stringify({ clients });
}

export interface Call { method?: string; token?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> }

export function makeCaller(env: Env, deps: { fetch?: typeof fetch; now?: () => Date } = {}) {
  const h = createHandler({ fetch: deps.fetch ?? fetch, now: deps.now ?? (() => new Date()) });
  return async (path: string, c: Call = {}) => {
    const headers: Record<string, string> = { ...(c.headers ?? {}) };
    if (c.token) headers.Authorization = `Bearer ${c.token}`;
    let body: string | undefined = c.rawBody;
    if (c.body !== undefined) {
      body = JSON.stringify(c.body);
      headers['Content-Type'] ??= 'application/json';
    }
    const res = await h(new Request(`https://voice.example.workers.dev${path}`, { method: c.method ?? (body ? 'POST' : 'GET'), headers, body }), env);
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* html etc */ }
    return { status: res.status, json, text, headers: res.headers };
  };
}

/** console.log を捕まえる（ログに秘密が出ないことの検査用） */
export function captureLogs(): { lines: string[]; restore: () => void } {
  const lines: string[] = [];
  const orig = console.log;
  console.log = (...a: unknown[]) => { lines.push(a.map(String).join(' ')); };
  return { lines, restore: () => { console.log = orig; } };
}
