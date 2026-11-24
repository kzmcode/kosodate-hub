// Bearer → 認証済みクライアント。Siri は端末トークン（SHA-256 照合）、Alexa はアカウントリンクで発行した署名付きトークン
import { type Env, getClients, signingKey, type Scope, type VoiceClient } from './config.ts';
import { looksLikeSignedToken, verifyToken } from './tokens.ts';
import { HttpError, sha256Hex, timingSafeEqual } from './util.ts';

const unauthorized = () => new HttpError(401, 'UNAUTHORIZED', '連携設定を確認してください', { 'WWW-Authenticate': 'Bearer' });

export function bearerOf(req: Request): string {
  const h = req.headers.get('Authorization') ?? '';
  // ショートカットでの手入力の揺れ（bearer の大小文字・全角スペース・前後の空白）を許容する。トークン本体は厳密に照合する
  const m = /^\s*bearer[^A-Za-z0-9._~+/=-]+([A-Za-z0-9._~+/=-]{20,2048})[^A-Za-z0-9._~+/=-]*$/i.exec(h);
  if (!m) throw unauthorized();
  return m[1];
}

export async function authenticate(env: Env, token: string): Promise<VoiceClient> {
  const clients = getClients(env);
  let found: VoiceClient | undefined;
  if (looksLikeSignedToken(token)) {
    const key = signingKey(env);
    if (!key) throw unauthorized();
    const c = await verifyToken(key, token, 'access', Math.floor(Date.now() / 1000));
    const cl = c && clients.find((x) => x.id === c.cid);
    if (cl && cl.kind === 'alexa' && cl.generation === c!.gen) found = cl;
  } else {
    const h = await sha256Hex(token);
    // 全件を比較して、一致位置で処理時間が変わらないようにする
    for (const cl of clients) if (cl.kind === 'siri' && timingSafeEqual(cl.tokenSha256, h)) found = cl;
  }
  if (!found || found.disabled) throw unauthorized();
  return found;
}

export function requireScope(c: VoiceClient, s: Scope): void {
  if (!c.scopes.includes(s)) throw new HttpError(403, 'SCOPE_DENIED', 'この操作は許可されていません');
}
