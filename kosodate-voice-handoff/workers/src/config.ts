// 環境変数と認証情報設定（VOICE_CLIENTS_JSON）の読込・検証
import { ID_RE } from './util.ts';

export interface Env {
  FIREBASE_PROJECT_ID?: string;
  GOOGLE_CLIENT_EMAIL?: string;
  GOOGLE_PRIVATE_KEY?: string;
  TOKEN_SIGNING_KEY?: string;
  VOICE_CLIENTS_JSON?: string;
  /** テスト/ローカル専用。localhost 以外は拒否 */
  FIRESTORE_EMULATOR_HOST?: string;
}

export type Scope = 'write' | 'read';

interface ClientBase {
  id: string;
  familyId: string;
  childId: string;
  recorderUid: string;
  /** null = 実施者未確認 */
  performerUid: string | null;
  scopes: Scope[];
  disabled: boolean;
}
export interface SiriClient extends ClientBase {
  kind: 'siri';
  tokenSha256: string;
}
export interface AlexaClient extends ClientBase {
  kind: 'alexa';
  linkCodeSha256: string;
  oauthClientId: string;
  oauthClientSecretSha256: string;
  redirectUris: string[];
  /** 上げると発行済みトークンが全て無効になる */
  generation: number;
}
export type VoiceClient = SiriClient | AlexaClient;

const HEX64 = /^[0-9a-f]{64}$/;

function fail(msg: string): never {
  // 値そのものは出さない（秘密が含まれ得る）
  throw new Error(`VOICE_CLIENTS_JSON invalid: ${msg}`);
}

function idField(o: Record<string, unknown>, k: string, i: number): string {
  const v = o[k];
  if (typeof v !== 'string' || !ID_RE.test(v)) fail(`clients[${i}].${k}`);
  return v;
}

export function parseClients(raw: string | undefined): VoiceClient[] {
  if (!raw) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    fail('not JSON');
  }
  const list = (doc as { clients?: unknown })?.clients;
  if (!Array.isArray(list)) fail('clients must be an array');
  const ids = new Set<string>();
  const hashes = new Set<string>();
  return list.map((x, i): VoiceClient => {
    if (typeof x !== 'object' || x === null) fail(`clients[${i}]`);
    const o = x as Record<string, unknown>;
    const id = idField(o, 'id', i);
    if (ids.has(id)) fail(`duplicate id clients[${i}]`);
    ids.add(id);
    const kind = o.kind;
    if (kind !== 'siri' && kind !== 'alexa') fail(`clients[${i}].kind`);
    const recorderUid = idField(o, 'recorderUid', i);
    let performerUid: string | null;
    if (o.performerUid === undefined) performerUid = kind === 'siri' ? recorderUid : null;
    else if (o.performerUid === null) performerUid = null;
    else performerUid = idField(o, 'performerUid', i);
    const scopes = o.scopes === undefined ? (['write', 'read'] as Scope[]) : o.scopes;
    if (!Array.isArray(scopes) || scopes.some((s) => s !== 'write' && s !== 'read')) fail(`clients[${i}].scopes`);
    const base: ClientBase = {
      id,
      familyId: idField(o, 'familyId', i),
      childId: idField(o, 'childId', i),
      recorderUid,
      performerUid,
      scopes: scopes as Scope[],
      disabled: o.disabled === true,
    };
    if (kind === 'siri') {
      const h = o.tokenSha256;
      if (typeof h !== 'string' || !HEX64.test(h)) fail(`clients[${i}].tokenSha256`);
      if (hashes.has(h)) fail(`duplicate token clients[${i}]`);
      hashes.add(h);
      return { ...base, kind, tokenSha256: h };
    }
    const lc = o.linkCodeSha256, cs = o.oauthClientSecretSha256, cid = o.oauthClientId, ru = o.redirectUris, gen = o.generation ?? 1;
    if (typeof lc !== 'string' || !HEX64.test(lc)) fail(`clients[${i}].linkCodeSha256`);
    if (typeof cs !== 'string' || !HEX64.test(cs)) fail(`clients[${i}].oauthClientSecretSha256`);
    if (typeof cid !== 'string' || !/^[A-Za-z0-9._-]{8,128}$/.test(cid)) fail(`clients[${i}].oauthClientId`);
    if (!Array.isArray(ru) || ru.length === 0 || ru.some((u) => typeof u !== 'string' || !/^https:\/\/[^\s?#]+$/.test(u))) {
      fail(`clients[${i}].redirectUris`);
    }
    if (typeof gen !== 'number' || !Number.isInteger(gen) || gen < 1) fail(`clients[${i}].generation`);
    return { ...base, kind, linkCodeSha256: lc, oauthClientSecretSha256: cs, oauthClientId: cid, redirectUris: ru as string[], generation: gen };
  });
}

let cache: { raw: string | undefined; clients: VoiceClient[] } | null = null;
export function getClients(env: Env): VoiceClient[] {
  if (!cache || cache.raw !== env.VOICE_CLIENTS_JSON) cache = { raw: env.VOICE_CLIENTS_JSON, clients: parseClients(env.VOICE_CLIENTS_JSON) };
  return cache.clients;
}

/** 保護 API に必要な設定がそろっているか（そろっていなければ 503 で fail-closed） */
export function firestoreConfigured(env: Env): boolean {
  if (!env.FIREBASE_PROJECT_ID || !ID_RE.test(env.FIREBASE_PROJECT_ID)) return false;
  if (env.FIRESTORE_EMULATOR_HOST) return true;
  return !!env.GOOGLE_CLIENT_EMAIL && !!env.GOOGLE_PRIVATE_KEY;
}

export function signingKey(env: Env): string | null {
  const k = env.TOKEN_SIGNING_KEY;
  return k && k.length >= 32 ? k : null;
}
