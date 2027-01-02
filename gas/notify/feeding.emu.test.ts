// 授乳後のリマインド：最後の授乳の検索・ジョブ作成・送信直前の再確認（npm run test:emu）
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dbFor } from '../core/context';
import { Timestamp } from '../core/firestore';
import { createNodePlatform } from '../core/platform/node';
import { ensureFeedingJobs, processJob } from './index';
import { setSender } from './fcm';
import { feedingJobId } from './quiet';

const platform = createNodePlatform({ ...process.env, DISABLE_RATE_LIMIT: '1' });
const db = dbFor(platform);
const MIN = 60000;
const noon = Date.UTC(2026, 9, 8, 3);   // JST 12:00
const night = Date.UTC(2026, 9, 8, 11); // JST 20:00（3 時間後は静穏時間の 23:00）
const at = (ms: number) => new Date(ms);
let seq = 0;
let sent: string[] = [];

function setup(reminder: Record<string, unknown> = { enabled: true, minutes: 180, ignoreQuietHours: false }) {
  const n = `feed${Date.now()}-${seq++}`;
  const fam = `families/${n}`;
  const on = `${n}-on`;
  const off = `${n}-off`;
  db.doc(fam).set({ name: 'F', status: 'active' });
  for (const uid of [on, off]) {
    db.doc(`${fam}/members/${uid}`).set({ uid, status: 'active' });
    db.doc(`users/${uid}/devices/d`).set({ fcmToken: `tok-${uid}`, pushEnabled: true });
  }
  db.doc(`users/${on}`).set({ settings: { feedingReminder: reminder } });
  db.doc(`users/${off}`).set({ settings: {} });
  db.doc(`${fam}/children/c`).set({ nickname: 'C', status: 'active' });
  const event = (id: string, ms: number, extra: Record<string, unknown> = {}) =>
    db.doc(`${fam}/children/c/events/${id}`).set({ type: 'feeding', status: 'active', occurredAt: Timestamp.fromMillis(ms), ...extra });
  const job = (id: string, ms: number, minutes = 180) => db.doc(`notificationJobs/${feedingJobId(id, ms, minutes, on)}`);
  return { familyId: n, on, event, job };
}

beforeEach(() => { sent = []; setSender((_p, m) => { sent.push(`${m.token}:${m.body}`); return { ok: true }; }); });
afterEach(() => setSender(null));

describe('feeding reminder', () => {
  it('creates one job per feeding for enabled members only, and sends it once', () => {
    const f = setup();
    f.event('a', noon);
    f.event('pump', noon + 60 * MIN, { type: 'pumping' });
    f.event('void', noon + 60 * MIN, { status: 'void' });
    expect(ensureFeedingJobs(db, f.familyId, at(noon + 179 * MIN))).toBe(0);
    const due = at(noon + 182 * MIN);
    expect(ensureFeedingJobs(db, f.familyId, due)).toBe(1);
    expect(ensureFeedingJobs(db, f.familyId, due)).toBe(0);
    expect(processJob(db, platform, f.job('a', noon), due)).toBe('sent');
    expect(processJob(db, platform, f.job('a', noon), due)).toBe('unclaimed');
    expect(ensureFeedingJobs(db, f.familyId, at(noon + 187 * MIN))).toBe(0);
    expect(sent).toEqual([`tok-${f.on}:前回の授乳から3時間たちました`]);
  });

  it('ignores feedings found too late', () => {
    const f = setup();
    f.event('a', noon);
    expect(ensureFeedingJobs(db, f.familyId, at(noon + 240 * MIN))).toBe(0);
  });

  it('does not send after a new feeding, a time correction or a setting change', () => {
    const due = at(noon + 180 * MIN);
    const prepare = () => { const f = setup(); f.event('a', noon); expect(ensureFeedingJobs(db, f.familyId, due)).toBe(1); return f; };
    const next = prepare();
    next.event('b', noon + 179 * MIN);
    expect(processJob(db, platform, next.job('a', noon), due)).toBe('skipped');
    const fixed = prepare();
    fixed.event('a', noon + 30 * MIN);
    expect(processJob(db, platform, fixed.job('a', noon), due)).toBe('skipped');
    const voided = prepare();
    voided.event('a', noon, { status: 'void' });
    expect(processJob(db, platform, voided.job('a', noon), due)).toBe('skipped');
    const changed = prepare();
    db.doc(`users/${changed.on}`).set({ settings: { feedingReminder: { enabled: true, minutes: 240 } } });
    expect(processJob(db, platform, changed.job('a', noon), due)).toBe('skipped');
    expect(sent).toEqual([]);
  });

  it('defers during quiet hours and rechecks in the morning, unless overridden', () => {
    const due = at(night + 180 * MIN);
    const morning = at(night + 11 * 60 * MIN); // JST 07:00
    const f = setup();
    f.event('a', night);
    ensureFeedingJobs(db, f.familyId, due);
    expect(processJob(db, platform, f.job('a', night), due)).toBe('deferred');
    expect(processJob(db, platform, f.job('a', night), morning)).toBe('sent');
    const g = setup({ enabled: true, minutes: 180, ignoreQuietHours: true });
    g.event('a', night);
    ensureFeedingJobs(db, g.familyId, due);
    expect(processJob(db, platform, g.job('a', night), due)).toBe('sent');
    expect(sent).toEqual([`tok-${f.on}:前回の授乳から3時間以上たちました`, `tok-${g.on}:前回の授乳から3時間たちました`]);
  });
});
