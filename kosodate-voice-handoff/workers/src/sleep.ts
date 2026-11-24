// web/src/features/records/logic/sleep.ts の pairSleepEvents / currentSleepState を移植。
// PWA と同じ判定で「いま寝ているか」を決めるため、ロジックを変えるときは両方を同時に直すこと
// （test/sleep.test.ts は PWA 側と同じ規則を検証している）。

export const SLEEP_DUPLICATE_MS = 30 * 60 * 1000;

export interface SleepEv {
  id: string;
  type: string;
  occurredAt: Date;
  sessionId?: string;
}
type State = 'closed' | 'open' | 'unended' | 'unstarted';
interface Pair { start?: SleepEv; end?: SleepEv; state: State }

export function pairSleepEvents(events: SleepEv[]): Pair[] {
  const list = events
    .filter((e) => e.type === 'sleep_start' || e.type === 'sleep_end')
    .slice()
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || (a.type === b.type ? 0 : a.type === 'sleep_end' ? -1 : 1));
  const out: Pair[] = [];
  let cur: SleepEv | null = null;
  let lastWake: Date | null = null;
  for (const e of list) {
    const t = e.occurredAt.getTime();
    if (e.type === 'sleep_start') {
      if (cur) {
        if (t - cur.occurredAt.getTime() <= SLEEP_DUPLICATE_MS) continue;
        out.push({ start: cur, state: 'unended' });
      }
      cur = e;
    } else if (cur) {
      out.push({ start: cur, end: e, state: 'closed' });
      cur = null;
      lastWake = e.occurredAt;
    } else {
      if (lastWake && t - lastWake.getTime() <= SLEEP_DUPLICATE_MS) continue;
      lastWake = e.occurredAt;
      out.push({ end: e, state: 'unstarted' });
    }
  }
  if (cur) out.push({ start: cur, state: 'open' });
  return out;
}

export type CurrentSleep =
  | { kind: 'sleeping'; since: Date; sessionId: string; startEventId: string }
  | { kind: 'awake'; lastWake: Date | null };

export function currentSleep(events: SleepEv[]): CurrentSleep {
  const pairs = pairSleepEvents(events);
  const open = pairs.find((p) => p.state === 'open');
  if (open?.start) {
    return { kind: 'sleeping', since: open.start.occurredAt, sessionId: open.start.sessionId ?? open.start.id, startEventId: open.start.id };
  }
  let last: Date | null = null;
  for (const p of pairs) if (p.end && (!last || p.end.occurredAt > last)) last = p.end.occurredAt;
  return { kind: 'awake', lastWake: last };
}
