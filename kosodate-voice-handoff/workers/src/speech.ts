// 音声で読み上げる短い日本語（Asia/Tokyo）

const TZ = 'Asia/Tokyo';
const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function parts(d: Date): { ymd: string; h: number; m: number } {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { ymd: `${p.year}-${p.month}-${p.day}`, h: Number(p.hour), m: Number(p.minute) };
}

/** 「今日の14時5分」「昨日の23時40分」「11月10日の8時」 */
export function spokenTime(at: Date, now: Date): string {
  const a = parts(at);
  const today = parts(now).ymd;
  const yesterday = parts(new Date(now.getTime() - 86400000)).ymd;
  const hm = `${a.h}時${a.m === 0 ? '' : `${a.m}分`}`;
  if (a.ymd === today) return `今日の${hm}`;
  if (a.ymd === yesterday) return `昨日の${hm}`;
  const [, mo, d] = a.ymd.split('-').map(Number);
  return `${mo}月${d}日の${hm}`;
}

/** 「5分」「2時間10分」「1日と3時間」 */
export function spokenDuration(minutes: number): string {
  const m = Math.max(0, Math.floor(minutes));
  if (m < 60) return `${m}分`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 24) return r ? `${h}時間${r}分` : `${h}時間`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `${d}日と${rh}時間` : `${d}日`;
}

/** 「2時間10分たっています」。1分未満は「たった今の記録です」 */
export function agoPhrase(minutes: number): string {
  return minutes < 1 ? 'たった今の記録です' : `${spokenDuration(minutes)}たっています`;
}

export function elapsedMinutes(at: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - at.getTime()) / 60000));
}

export const FEEDING_LABEL: Record<string, string> = { formula: 'ミルク', expressed_breast_milk: '搾母乳', breast: '母乳' };

/** 「左10分、右5分」「左10分」 */
export function breastPhrase(leftMin: number, rightMin: number): string {
  return [leftMin ? `左${leftMin}分` : '', rightMin ? `右${rightMin}分` : ''].filter(Boolean).join('、');
}

export function feedingSummary(p: Record<string, unknown>): string {
  const label = FEEDING_LABEL[String(p.method)] ?? '授乳';
  if (p.method === 'breast') {
    const min = (v: unknown) => (typeof v === 'number' ? Math.round(v / 60) : 0);
    const t = breastPhrase(min(p.leftSeconds), min(p.rightSeconds));
    return t ? `${label}、${t}` : label;
  }
  return typeof p.consumedMl === 'number' ? `${label}${p.consumedMl}ミリ` : label;
}

export function pumpingSummary(p: Record<string, unknown>): string {
  return typeof p.expressedMl === 'number' ? `${p.expressedMl}ミリ` : '量の記録なし';
}

export function diaperSummary(p: Record<string, unknown>): string {
  const u = p.urine === 'yes', s = p.stool === 'yes';
  if (u && s) return 'おしっことうんち';
  if (u) return 'おしっこ';
  if (s) return 'うんち';
  return '交換のみ';
}

export const BATH_LABEL: Record<string, string> = { sponge: 'スポンジ', tub: '浴槽' };
export const VOMIT_LABEL: Record<string, string> = { small: '少量', medium: '中くらい', large: '多め', unknown: '量は不明' };

export function bathSummary(p: Record<string, unknown>): string {
  const m = BATH_LABEL[String(p.bathingMode)];
  return m ? `沐浴、${m}` : '沐浴';
}
export function vomitSummary(p: Record<string, unknown>): string {
  const a = VOMIT_LABEL[String(p.amountCategory)];
  return a ? `吐いた、${a}` : '吐いた';
}
