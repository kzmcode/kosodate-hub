// サービスアカウント（JWT Bearer, RS256）→ Google OAuth2 アクセストークン
// トークンは isolate 内で有効期限まで再利用し、毎リクエストの署名・外部呼出しを避ける。
import { b64urlFromBytes, b64urlFromString, HttpError } from './util.ts';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const SCOPE = 'https://www.googleapis.com/auth/datastore';

let cachedKey: { pem: string; key: Promise<CryptoKey> } | null = null;
let cachedToken: { email: string; token: string; exp: number } | null = null;

function pemToDer(pem: string): ArrayBuffer {
  // Secret に "\n" がエスケープされた形で入っていても受け付ける
  const body = pem.replace(/\\n/g, '\n').replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

function importKey(pem: string): Promise<CryptoKey> {
  if (!cachedKey || cachedKey.pem !== pem) {
    const key = crypto.subtle.importKey('pkcs8', pemToDer(pem), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    key.catch(() => { cachedKey = null; });
    cachedKey = { pem, key };
  }
  return cachedKey.key;
}

export async function signServiceAccountJwt(email: string, pem: string, nowSec: number): Promise<string> {
  const header = b64urlFromString(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64urlFromString(JSON.stringify({ iss: email, scope: SCOPE, aud: TOKEN_URL, iat: nowSec, exp: nowSec + 3600 }));
  const input = `${header}.${claims}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', await importKey(pem), new TextEncoder().encode(input));
  return `${input}.${b64urlFromBytes(new Uint8Array(sig))}`;
}

export async function getGoogleAccessToken(email: string, pem: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.email === email && cachedToken.exp - 300 > now) return cachedToken.token;
  let assertion: string;
  try {
    assertion = await signServiceAccountJwt(email, pem, now);
  } catch {
    throw new HttpError(503, 'BACKEND_CONFIG', '保存先の設定に問題があります');
  }
  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
  });
  if (!res.ok) throw new HttpError(503, 'BACKEND_AUTH', '保存先に接続できませんでした');
  const j = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!j.access_token) throw new HttpError(503, 'BACKEND_AUTH', '保存先に接続できませんでした');
  cachedToken = { email, token: j.access_token, exp: now + (j.expires_in ?? 3600) };
  return j.access_token;
}

/** テスト用 */
export function _resetGoogleCache(): void {
  cachedKey = null;
  cachedToken = null;
}
