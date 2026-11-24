// HMAC-SHA256 署名付きトークン（状態を持たない。失効は client.generation / disabled で行う）
// 形式: kva.<base64url(JSON)>.<base64url(HMAC)>
import { b64urlFromString, bytesFromB64url, hmacB64url, timingSafeEqual } from './util.ts';

export type TokenKind = 'code' | 'access' | 'refresh';

export interface TokenClaims {
  t: TokenKind;
  /** VoiceClient.id */
  cid: string;
  gen: number;
  /** 期限（UNIX 秒）。refresh は無期限（generation で失効） */
  exp?: number;
  /** code のみ: redirect_uri と PKCE */
  ru?: string;
  cc?: string;
  ccm?: 'S256' | 'plain';
  /** 一意性のための乱数 */
  n: string;
}

const PREFIX = 'kva.';

export async function signToken(key: string, claims: Omit<TokenClaims, 'n'>): Promise<string> {
  const body = b64urlFromString(JSON.stringify({ ...claims, n: crypto.randomUUID() }));
  // 種別ごとに署名ドメインを分け、別種トークンの流用を防ぐ
  return `${PREFIX}${body}.${await hmacB64url(key, `${claims.t}|${PREFIX}${body}`)}`;
}

export const looksLikeSignedToken = (s: string): boolean => s.startsWith(PREFIX);

export async function verifyToken(key: string, token: string, kind: TokenKind, nowSec: number): Promise<TokenClaims | null> {
  if (!token.startsWith(PREFIX) || token.length > 2048) return null;
  const rest = token.slice(PREFIX.length);
  const dot = rest.indexOf('.');
  if (dot < 0) return null;
  const body = rest.slice(0, dot), sig = rest.slice(dot + 1);
  const expect = await hmacB64url(key, `${kind}|${PREFIX}${body}`);
  if (!timingSafeEqual(sig, expect)) return null;
  const bytes = bytesFromB64url(body);
  if (!bytes) return null;
  let c: TokenClaims;
  try {
    c = JSON.parse(new TextDecoder().decode(bytes)) as TokenClaims;
  } catch {
    return null;
  }
  if (c.t !== kind || typeof c.cid !== 'string' || typeof c.gen !== 'number') return null;
  if (kind !== 'refresh' && (typeof c.exp !== 'number' || c.exp < nowSec)) return null;
  return c;
}
