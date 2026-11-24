// Firestore REST v1 の最小非同期クライアント（Worker 用）
// 注意: サービスアカウント経由の操作は Security Rules を通らない。呼び出し側（adapter.ts）が
// 認可済み設定から組み立てたパスだけを渡すこと。ここでもパス要素の形式を検査する。
import { HttpError, ID_RE } from './util.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Value = Record<string, any>;

export interface Doc {
  path: string;
  id: string;
  data: Record<string, unknown>;
}

function toValue(v: unknown): Value {
  if (v === null) return { nullValue: null };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  switch (typeof v) {
    case 'boolean': return { booleanValue: v };
    case 'string': return { stringValue: v };
    case 'number':
      if (!Number.isFinite(v)) throw new Error('non-finite number');
      return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
    case 'object':
      if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
      return { mapValue: { fields: toFields(v as Record<string, unknown>) } };
    default:
      throw new Error(`unsupported value: ${typeof v}`);
  }
}

export function toFields(o: Record<string, unknown>): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = toValue(v);
  return out;
}

function fromValue(v: Value): unknown {
  if ('nullValue' in v) return null;
  if ('booleanValue' in v) return v.booleanValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('stringValue' in v) return v.stringValue;
  if ('timestampValue' in v) return new Date(v.timestampValue);
  if ('arrayValue' in v) return ((v.arrayValue.values ?? []) as Value[]).map(fromValue);
  if ('mapValue' in v) return fromFields(v.mapValue.fields ?? {});
  if ('referenceValue' in v) return v.referenceValue;
  return undefined; // bytes/geo は音声APIでは使わない
}

export function fromFields(f: Record<string, Value>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(f)) out[k] = fromValue(v);
  return out;
}

function checkPath(path: string, kind: 'doc' | 'collection'): void {
  const segs = path.split('/');
  if (segs.some((s) => !ID_RE.test(s))) throw new Error('invalid firestore path segment');
  if ((kind === 'doc') !== (segs.length % 2 === 0)) throw new Error('invalid firestore path');
}

export interface QuerySpec {
  /** 親ドキュメントのパス（例 families/f/children/c） */
  parent: string;
  collectionId: string;
  where: { field: string; op: 'EQUAL' | 'GREATER_THAN_OR_EQUAL'; value: unknown }[];
  orderBy: { field: string; direction: 'ASCENDING' | 'DESCENDING' };
  limit: number;
}

export class Firestore {
  readonly root: string;
  private readonly base: string;
  private readonly getToken: () => Promise<string>;
  private readonly fetchImpl: typeof fetch;
  constructor(projectId: string, baseUrl: string, getToken: () => Promise<string>, fetchImpl: typeof fetch = fetch) {
    this.getToken = getToken;
    this.fetchImpl = fetchImpl;
    if (!ID_RE.test(projectId)) throw new Error('invalid project id');
    this.root = `projects/${projectId}/databases/(default)/documents`;
    this.base = `${baseUrl}/v1/${this.root}`;
  }

  private async call(url: string, body: unknown): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await this.getToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(503, 'BACKEND_UNAVAILABLE', '保存先に接続できませんでした');
    }
    let json: unknown = null;
    try {
      json = await res.json();
    } catch { /* 本文なし */ }
    return { status: res.status, json };
  }

  private static backendError(status: number): HttpError {
    if (status === 401 || status === 403) return new HttpError(503, 'BACKEND_AUTH', '保存先の権限設定に問題があります');
    if (status === 429) return new HttpError(503, 'BACKEND_QUOTA', '保存先の利用上限に達しました');
    return new HttpError(503, 'BACKEND_UNAVAILABLE', '保存先に接続できませんでした');
  }

  async batchGet(paths: string[]): Promise<Map<string, Doc | null>> {
    paths.forEach((p) => checkPath(p, 'doc'));
    const { status, json } = await this.call(`${this.base}:batchGet`, { documents: paths.map((p) => `${this.root}/${p}`) });
    if (status !== 200 || !Array.isArray(json)) throw Firestore.backendError(status);
    const out = new Map<string, Doc | null>(paths.map((p) => [p, null]));
    for (const r of json as { found?: { name: string; fields?: Record<string, Value> } }[]) {
      if (!r.found) continue;
      const path = r.found.name.slice(this.root.length + 1);
      out.set(path, { path, id: path.split('/').pop()!, data: fromFields(r.found.fields ?? {}) });
    }
    return out;
  }

  async get(path: string): Promise<Doc | null> {
    return (await this.batchGet([path])).get(path) ?? null;
  }

  /** 存在しない場合のみ作成。serverTimeFields は REQUEST_TIME（serverTimestamp 相当）で埋める */
  async createIfAbsent(path: string, data: Record<string, unknown>, serverTimeFields: string[]): Promise<'created' | 'exists'> {
    checkPath(path, 'doc');
    const { status, json } = await this.call(`${this.base}:commit`, {
      writes: [{
        update: { name: `${this.root}/${path}`, fields: toFields(data) },
        currentDocument: { exists: false },
        updateTransforms: serverTimeFields.map((fieldPath) => ({ fieldPath, setToServerValue: 'REQUEST_TIME' })),
      }],
    });
    if (status === 200) return 'created';
    const st = (json as { error?: { status?: string } } | null)?.error?.status;
    if (status === 409 || st === 'ALREADY_EXISTS' || st === 'FAILED_PRECONDITION') return 'exists';
    throw Firestore.backendError(status);
  }

  async query(q: QuerySpec): Promise<Doc[]> {
    checkPath(q.parent, 'doc');
    if (!ID_RE.test(q.collectionId)) throw new Error('invalid collection');
    const filters = q.where.map((w) => ({ fieldFilter: { field: { fieldPath: w.field }, op: w.op, value: toValue(w.value) } }));
    const structuredQuery = {
      from: [{ collectionId: q.collectionId }],
      where: filters.length === 1 ? filters[0] : { compositeFilter: { op: 'AND', filters } },
      orderBy: [{ field: { fieldPath: q.orderBy.field }, direction: q.orderBy.direction }],
      limit: q.limit,
    };
    const { status, json } = await this.call(`${this.base}/${q.parent}:runQuery`, { structuredQuery });
    if (status !== 200 || !Array.isArray(json)) throw Firestore.backendError(status);
    const out: Doc[] = [];
    for (const r of json as { document?: { name: string; fields?: Record<string, Value> } }[]) {
      if (!r.document) continue;
      const path = r.document.name.slice(this.root.length + 1);
      out.push({ path, id: path.split('/').pop()!, data: fromFields(r.document.fields ?? {}) });
    }
    return out;
  }
}
