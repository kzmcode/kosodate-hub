// 音声入力 → 既存 PWA と同じ DailyEvent ドキュメントへの写像（web/src/lib/db.ts createEvent と同形）
// パスは認証済み設定（VoiceClient）の ID と、ここで生成するイベント ID だけから組み立てる。
import type { VoiceClient } from './config.ts';
import type { Doc, Firestore } from './firestore.ts';
import { currentSleep, type CurrentSleep, type SleepEv } from './sleep.ts';
import { agoPhrase, bathSummary, breastPhrase, diaperSummary, VOMIT_LABEL, vomitSummary, elapsedMinutes, feedingSummary, pumpingSummary, spokenDuration, spokenTime } from './speech.ts';
import { HttpError, sha256Hex } from './util.ts';
import type { LastType, VoiceInput } from './validate.ts';

export interface AuthorizedVoiceContext {
  client: VoiceClient;
  familyId: string;
  childId: string;
  recorderUid: string;
  /** null = 実施者未確認 */
  caregiverUid: string | null;
}

export interface RecordResult {
  status: 200 | 201;
  message: string;
  data: { recordId: string; eventType: VoiceInput['eventType']; occurredAt: string };
}
export interface LastResult {
  message: string;
  data: { eventType: LastType; occurredAt: string; elapsedMinutes: number; summary: string; sleeping?: boolean };
}

const forbidden = (code: string) => new HttpError(403, code, 'この操作は許可されていません');
const eventsParent = (c: AuthorizedVoiceContext) => `families/${c.familyId}/children/${c.childId}`;

/**
 * Rules の isActiveMember / childExists / caregiver 検証に相当する確認を毎回行う
 * （サービスアカウントは Rules をバイパスするため）。読取は batchGet 1 回。
 */
export async function authorize(fs: Firestore, client: VoiceClient): Promise<AuthorizedVoiceContext> {
  const fam = `families/${client.familyId}`;
  const paths = [
    fam,
    `${fam}/members/${client.recorderUid}`,
    `${fam}/children/${client.childId}`,
    `system/accountDeletion/users/${client.recorderUid}`,
  ];
  const perf = client.performerUid && client.performerUid !== client.recorderUid ? `${fam}/members/${client.performerUid}` : null;
  if (perf) paths.push(perf);
  const docs = await fs.batchGet(paths);
  if (docs.get(fam)?.data.status !== 'active') throw forbidden('FAMILY_INACTIVE');
  if (docs.get(paths[1])?.data.status !== 'active') throw forbidden('RECORDER_INACTIVE');
  if (!docs.get(paths[2])) throw forbidden('CHILD_NOT_FOUND');
  if (docs.get(paths[3])) throw forbidden('RECORDER_DELETING');
  let caregiverUid = client.performerUid;
  // 実施者が退出していたら「実施者未確認」にする（別人を実施者と偽らない）
  if (perf && docs.get(perf)?.data.status !== 'active') caregiverUid = null;
  return { client, familyId: client.familyId, childId: client.childId, recorderUid: client.recorderUid, caregiverUid };
}

export async function eventIdFor(clientId: string, idempotencyKey: string): Promise<string> {
  return `voice_${(await sha256Hex(`kosodate-voice:v1:${clientId}:${idempotencyKey}`)).slice(0, 32)}`;
}

function label(input: VoiceInput): string {
  switch (input.eventType) {
    case 'feeding': {
      const d = input.details;
      if (d.feedingMode === 'breast') return `母乳、${breastPhrase(d.leftMin, d.rightMin)}`;
      return `${d.feedingMode === 'formula' ? 'ミルク' : '搾母乳'}${d.amountMl}ミリ`;
    }
    case 'pumping': return `搾乳${input.details.amountMl}ミリ`;
    case 'diaper': return `おむつ、${({ wet: 'おしっこ', dirty: 'うんち', both: 'おしっことうんち' } as const)[input.details.diaperKind]}`;
    case 'bath': return bathSummary(input.details.bathingMode ? { bathingMode: input.details.bathingMode } : {});
    case 'vomit': return '吐いた記録';
    case 'sleep_start': return '寝た';
    case 'sleep_end': return '起きた';
  }
}

function payloadFor(input: VoiceInput): Record<string, unknown> | null {
  switch (input.eventType) {
    case 'feeding': {
      const d = input.details;
      if (d.feedingMode === 'breast') {
        // PWA（RecordSheet）と同じく、0 分の側は保存しない
        return { method: 'breast', ...(d.leftMin ? { leftSeconds: d.leftMin * 60 } : {}), ...(d.rightMin ? { rightSeconds: d.rightMin * 60 } : {}) };
      }
      return { method: d.feedingMode === 'formula' ? 'formula' : 'expressed_breast_milk', consumedMl: d.amountMl };
    }
    case 'pumping':
      return { expressedMl: input.details.amountMl };
    case 'diaper': {
      const k = input.details.diaperKind;
      return { urine: k === 'dirty' ? 'no' : 'yes', stool: k === 'wet' ? 'no' : 'yes', changed: true };
    }
    case 'bath':
      return input.details.bathingMode ? { bathingMode: input.details.bathingMode } : {};
    case 'vomit':
      return input.details.amount ? { amountCategory: input.details.amount } : {};
    default:
      return null; // 睡眠は状態から作る
  }
}

/** 同じ冪等キーの既存記録が、今回の依頼と同じ内容か */
function sameRequest(existing: Doc, ctx: AuthorizedVoiceContext, input: VoiceInput): boolean {
  const d = existing.data;
  if (d.type !== input.eventType || d.createdBy !== ctx.recorderUid || d.childId !== ctx.childId) return false;
  const want = payloadFor(input);
  if (!want) return true;
  const p = (d.payload ?? {}) as Record<string, unknown>;
  return Object.entries(want).every(([k, v]) => p[k] === v);
}

function duplicateResult(existing: Doc, input: VoiceInput): RecordResult {
  const at = existing.data.occurredAt instanceof Date ? existing.data.occurredAt : new Date();
  return {
    status: 200,
    message: `${label(input)}は、すでに記録済みです`,
    data: { recordId: existing.id, eventType: input.eventType, occurredAt: at.toISOString() },
  };
}

const SLEEP_LOOKBACK_MS = 48 * 3600 * 1000;

/** PWA ホームと同じく、直近の寝た/起きたから現在の睡眠状態を求める（既存インデックス type+status+occurredAt DESC を使用） */
export async function readSleepState(fs: Firestore, ctx: AuthorizedVoiceContext, now: Date): Promise<CurrentSleep> {
  const since = new Date(now.getTime() - SLEEP_LOOKBACK_MS);
  const lists = await Promise.all(['sleep_start', 'sleep_end'].map((type) => fs.query({
    parent: eventsParent(ctx),
    collectionId: 'events',
    where: [
      { field: 'type', op: 'EQUAL', value: type },
      { field: 'status', op: 'EQUAL', value: 'active' },
      { field: 'occurredAt', op: 'GREATER_THAN_OR_EQUAL', value: since },
    ],
    orderBy: { field: 'occurredAt', direction: 'DESCENDING' },
    limit: 5,
  })));
  const evs: SleepEv[] = lists.flat()
    .filter((d) => d.data.occurredAt instanceof Date)
    .map((d) => ({ id: d.id, type: String(d.data.type), occurredAt: d.data.occurredAt as Date, sessionId: typeof d.data.sessionId === 'string' ? d.data.sessionId : undefined }));
  return currentSleep(evs);
}

export async function recordEvent(fs: Firestore, ctx: AuthorizedVoiceContext, input: VoiceInput, now: Date): Promise<RecordResult> {
  const id = await eventIdFor(ctx.client.id, input.idempotencyKey);
  const path = `${eventsParent(ctx)}/events/${id}`;

  // 1) 冪等: 同じキーの記録があれば内容を比べて返す（睡眠の状態判定より先に行う）
  const existing = await fs.get(path);
  if (existing) {
    if (!sameRequest(existing, ctx, input)) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', '確認が必要です。記録できませんでした');
    return duplicateResult(existing, input);
  }

  // 2) 種別ごとの payload
  let payload = payloadFor(input);
  let sessionId: string | undefined;
  let message = `${label(input)}を記録しました`;
  if (input.eventType === 'vomit') message = `吐いたことを記録しました${input.details.amount ? `。量は${VOMIT_LABEL[input.details.amount]}です` : ''}`;
  if (input.eventType === 'sleep_start' || input.eventType === 'sleep_end') {
    const s = await readSleepState(fs, ctx, now);
    if (input.eventType === 'sleep_start') {
      if (s.kind === 'sleeping') {
        throw new HttpError(409, 'ALREADY_SLEEPING', `${spokenTime(s.since, now)}から寝ている記録があります。起きたときは、起きたよ、と記録してください`);
      }
      sessionId = crypto.randomUUID();
      payload = { sessionId };
      message = '寝たことを記録しました';
    } else {
      if (s.kind !== 'sleeping') throw new HttpError(409, 'NOT_SLEEPING', '寝た記録がないため、起きたを記録できませんでした。アプリで確認してください');
      sessionId = s.sessionId;
      payload = { sessionId: s.sessionId, startEventId: s.startEventId };
      message = `起きたことを記録しました。${spokenDuration(elapsedMinutes(s.since, now))}寝ていました`;
    }
  }

  const doc: Record<string, unknown> = {
    schemaVersion: 1,
    childId: ctx.childId,
    type: input.eventType,
    occurredAt: now,
    recordedAt: now,
    createdBy: ctx.recorderUid,
    updatedBy: ctx.recorderUid,
    caregiverUid: ctx.caregiverUid,
    sessionId,
    payload: payload!,
    revision: 1,
    status: 'active',
  };

  // 3) 存在しない場合のみ作成（同時の再送でも 1 件）
  const r = await fs.createIfAbsent(path, doc, ['createdAt', 'updatedAt']);
  if (r === 'exists') {
    const again = await fs.get(path);
    if (!again || !sameRequest(again, ctx, input)) throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', '確認が必要です。記録できませんでした');
    return duplicateResult(again, input);
  }
  return { status: 201, message, data: { recordId: id, eventType: input.eventType, occurredAt: now.toISOString() } };
}

async function latestOfType(fs: Firestore, ctx: AuthorizedVoiceContext, type: string): Promise<Doc | null> {
  // PWA の useLatestOfType と同じクエリ
  const r = await fs.query({
    parent: eventsParent(ctx),
    collectionId: 'events',
    where: [{ field: 'type', op: 'EQUAL', value: type }, { field: 'status', op: 'EQUAL', value: 'active' }],
    orderBy: { field: 'occurredAt', direction: 'DESCENDING' },
    limit: 1,
  });
  return r[0] ?? null;
}

const noRecord = () => new HttpError(404, 'NO_RECORD', 'まだ記録がありません');

export async function getLast(fs: Firestore, ctx: AuthorizedVoiceContext, type: LastType, now: Date): Promise<LastResult> {
  if (type === 'sleep') {
    const s = await readSleepState(fs, ctx, now);
    if (s.kind === 'sleeping') {
      const el = elapsedMinutes(s.since, now);
      return {
        message: `${spokenTime(s.since, now)}から寝ています。${agoPhrase(el)}`,
        data: { eventType: 'sleep', occurredAt: s.since.toISOString(), elapsedMinutes: el, summary: '睡眠中', sleeping: true },
      };
    }
    if (!s.lastWake) throw noRecord();
    const el = elapsedMinutes(s.lastWake, now);
    return {
      message: `最後に起きたのは${spokenTime(s.lastWake, now)}です。${agoPhrase(el)}`,
      data: { eventType: 'sleep', occurredAt: s.lastWake.toISOString(), elapsedMinutes: el, summary: '起きている', sleeping: false },
    };
  }
  const d = await latestOfType(fs, ctx, type);
  if (!d || !(d.data.occurredAt instanceof Date)) throw noRecord();
  const at = d.data.occurredAt;
  const p = (d.data.payload ?? {}) as Record<string, unknown>;
  const summary = { feeding: feedingSummary, pumping: pumpingSummary, diaper: diaperSummary, bath: bathSummary, vomit: vomitSummary }[type](p);
  const el = elapsedMinutes(at, now);
  const what = { feeding: '授乳', pumping: '搾乳', diaper: 'おむつ', bath: '沐浴', vomit: '吐いた記録' }[type];
  // 沐浴・吐いたは種類名が要約に含まれるので、詳細がなければ「、沐浴です」を省く
  const detail = type === 'bath' || type === 'vomit' ? summary.replace(/^(沐浴|吐いた)、?/, '') : summary;
  return {
    message: `最後の${what}は、${spokenTime(at, now)}${detail ? `、${detail}` : ''}です。${agoPhrase(el)}`,
    data: { eventType: type, occurredAt: at.toISOString(), elapsedMinutes: el, summary },
  };
}
