// 外部から受け取る JSON の実行時検証（未知フィールドは拒否）
import { HttpError } from './util.ts';

// 冪等キーは保存 ID の材料としてハッシュ化するだけなので UUID 形式は求めない（ショートカットで作りやすくするため）。
// 8〜128 文字・制御文字なし。例: UUID、「2026/11/17 18:05:33-58392」
const IDEMPOTENCY_KEY_RE = /^[^\u0000-\u001f\u007f]{8,128}$/u;

/** 既存 PWA / Rules の上限（feedingOk: consumedMl 0..500）に合わせる。0 は「量の記録」として意味がないので 1 から */
export const MAX_ML = 500;
/** Rules の feedingOk: leftSeconds / rightSeconds 0..7200（PWA は分で入力し秒で保存） */
export const MAX_BREAST_MIN = 120;

export type VoiceInput =
  | { eventType: 'feeding'; details: { feedingMode: 'formula' | 'expressed_milk'; amountMl: number }; idempotencyKey: string }
  | { eventType: 'feeding'; details: { feedingMode: 'breast'; leftMin: number; rightMin: number }; idempotencyKey: string }
  | { eventType: 'pumping'; details: { amountMl: number }; idempotencyKey: string }
  | { eventType: 'diaper'; details: { diaperKind: 'wet' | 'dirty' | 'both' }; idempotencyKey: string }
  | { eventType: 'bath'; details: { bathingMode?: BathingMode }; idempotencyKey: string }
  | { eventType: 'vomit'; details: { amount?: VomitAmount }; idempotencyKey: string }
  | { eventType: 'sleep_start' | 'sleep_end'; details: Record<string, never>; idempotencyKey: string };

export type BathingMode = 'sponge' | 'tub';
export type DiaperKind = 'wet' | 'dirty' | 'both';
export type VomitAmount = 'small' | 'medium' | 'large';

/** ID か日本語（ショートカットのメニュー項目そのまま）を受け付ける。未指定は undefined */
function choice<T extends string>(v: unknown, map: Record<string, T>, code: string, msg: string): T | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const t = typeof v === 'string' ? map[dictationText(v)] : undefined;
  if (!t) throw bad(code, msg);
  return t;
}
/**
 * おむつの種類。メニューの項目名・ID のほか、Siri への自由な答え（「おしっこです」「オシッコ」「どっちも」
 * 「うんちとおしっこ」）も読む。文中の語で判定し、打ち消し（「うんちはない」）や読めない答えは保存しない。
 */
const WET_RE = /(しっこ|尿|小さいほう|小のほう|^小$|^wet$)/;
const DIRTY_RE = /(うんち|うんこ|べん|便|大きいほう|大のほう|^大$|^dirty$)/;
const BOTH_RE = /(両方|りょうほう|どっちも|どちらも|全部|ぜんぶ|^both$)/;
const NEGATION_RE = /(ない|なし|無し|無い|じゃなく|ではなく)/;

/** カタカナをひらがなへ（「オシッコ」「ウンチ」対策） */
const toHiragana = (t: string) => t.replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

function diaperKindOf(v: unknown): DiaperKind {
  const err = () => bad('INVALID_DIAPER_KIND', 'おしっこ、うんち、両方のどれかを教えてください');
  if (typeof v !== 'string') throw err();
  const t = toHiragana(dictationText(v)).toLowerCase();
  if (t === '' || NEGATION_RE.test(t)) throw err();
  const both = BOTH_RE.test(t), wet = WET_RE.test(t), dirty = DIRTY_RE.test(t);
  if (both || (wet && dirty)) return 'both';
  if (wet) return 'wet';
  if (dirty) return 'dirty';
  throw err();
}
const BATH_MAP: Record<string, BathingMode> = { sponge: 'sponge', tub: 'tub', スポンジ: 'sponge', 沐浴布: 'sponge', 清拭: 'sponge', 浴槽: 'tub', ベビーバス: 'tub', お風呂: 'tub', 風呂: 'tub' };
const VOMIT_MAP: Record<string, VomitAmount> = {
  small: 'small', medium: 'medium', large: 'large',
  少量: 'small', 少し: 'small', ちょっと: 'small', 少なめ: 'small',
  中くらい: 'medium', 普通: 'medium', ふつう: 'medium',
  多め: 'large', 多い: 'large', たくさん: 'large', 大量: 'large',
};

const bad = (code: string, message: string) => new HttpError(400, code, message);

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}
function onlyKeys(o: Record<string, unknown>, allowed: string[]): void {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) throw bad('UNKNOWN_FIELD', '対応していない項目が含まれています');
}

function amountOf(raw: unknown): number {
  const ml = numberText(raw, ML_SUFFIX);
  if (ml === undefined || ml === null || ml === '') throw bad('AMOUNT_REQUIRED', '量を教えてください');
  if (typeof ml !== 'number' || !Number.isInteger(ml) || ml < 1 || ml > MAX_ML) {
    throw bad('INVALID_AMOUNT', `量は1から${MAX_ML}ミリの整数で教えてください`);
  }
  return ml;
}

/** 母乳の片側の分。未指定は 0（その側はしていない） */
const KANJI_DIGIT: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

/** 「百二十」「十五」「三」など 999 までの漢数字。読めなければ null */
function kanjiNumber(t: string): number | null {
  if (!/^[〇零一二三四五六七八九十百]+$/.test(t)) return null;
  let total = 0, cur = -1;
  for (const ch of t) {
    if (ch === '百' || ch === '十') {
      total += (cur < 0 ? 1 : cur) * (ch === '百' ? 100 : 10);
      cur = -1;
    } else {
      if (cur >= 0) return null; // 「一二」のような並びは読まない
      cur = KANJI_DIGIT[ch];
    }
  }
  return total + (cur < 0 ? 0 : cur);
}

/**
 * Siri の音声入力は文末に「。」などを自動で付けるため、NFKC・空白除去に加えて末尾の句読点・記号を外す。
 * （「120ミリ。」「10分。」「浴槽。」を手入力と同じに扱う）
 */
function dictationText(v: string): string {
  return v.normalize('NFKC').replace(/\s+/g, '').replace(/[。、．，.,!?！？・…]+$/u, '');
}

/**
 * ショートカットの「テキスト」入力（音声入力の「10分」「１２０ミリ」「百二十ミリリットル」）を数に直す。
 * 単位（suffix）は末尾の 1 つだけ外す。読めない文字列はそのまま返し、後段で 400 にする。
 */
function numberText(v: unknown, suffix: RegExp): unknown {
  if (typeof v !== 'string') return v;
  const t = dictationText(v).replace(suffix, '');
  if (t === '') return '';
  if (/^\d+$/.test(t)) return Number(t);
  if (/^(ゼロ|ぜろ|れい|なし|無し)$/.test(t)) return 0; // 「左は何分？」に「ゼロ」「なし」と答えた場合
  return kanjiNumber(t) ?? v;
}
const MINUTE_SUFFIX = /(分間|分|ふん|ぷん)$/;
const ML_SUFFIX = /(ミリリットル|みりりっとる|ミリ|みり|ml|mL|ML|cc|CC|シーシー)$/;

function minutesOf(raw: unknown): number {
  const v = numberText(raw, MINUTE_SUFFIX);
  if (v === undefined || v === null || v === '') return 0;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > MAX_BREAST_MIN) {
    throw bad('INVALID_BREAST_TIME', `母乳の時間は、左右それぞれ0から${MAX_BREAST_MIN}分の整数で教えてください`);
  }
  return v;
}

export function parseVoiceInput(text: string, headerKey: string | null): VoiceInput {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw bad('INVALID_JSON', 'データの形式が正しくありません');
  }
  if (!isObj(body)) throw bad('INVALID_JSON', 'データの形式が正しくありません');
  // householdId / childId / recordedBy / performedBy / source 等はここで拒否される
  onlyKeys(body, ['eventType', 'details', 'idempotencyKey']);
  const { eventType, details, idempotencyKey } = body;
  if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_RE.test(idempotencyKey)) throw bad('INVALID_IDEMPOTENCY_KEY', 'リクエストIDが正しくありません');
  if (headerKey !== null && headerKey.toLowerCase() !== idempotencyKey.toLowerCase()) throw bad('IDEMPOTENCY_KEY_MISMATCH', 'リクエストIDが一致しません');
  const key = idempotencyKey.toLowerCase();
  if (!isObj(details)) throw bad('INVALID_DETAILS', '記録の内容が正しくありません');

  switch (eventType) {
    case 'feeding': {
      const mode = details.feedingMode;
      if (mode === 'breast') {
        onlyKeys(details, ['feedingMode', 'leftMin', 'rightMin']);
        const l = minutesOf(details.leftMin), r = minutesOf(details.rightMin);
        if (l + r === 0) throw bad('BREAST_TIME_REQUIRED', '左右それぞれ何分か教えてください');
        return { eventType, details: { feedingMode: 'breast', leftMin: l, rightMin: r }, idempotencyKey: key };
      }
      onlyKeys(details, ['feedingMode', 'amountMl']);
      if (mode !== 'formula' && mode !== 'expressed_milk') throw bad('INVALID_FEEDING_MODE', '授乳の種類が正しくありません');
      return { eventType, details: { feedingMode: mode, amountMl: amountOf(details.amountMl) }, idempotencyKey: key };
    }
    case 'pumping':
      onlyKeys(details, ['amountMl']);
      return { eventType, details: { amountMl: amountOf(details.amountMl) }, idempotencyKey: key };
    case 'diaper': {
      onlyKeys(details, ['diaperKind']);
      // メニューの項目名や、Siri の「入力を要求」への自由な答えをそのまま送ってよい
      const k = diaperKindOf(details.diaperKind);
      return { eventType, details: { diaperKind: k }, idempotencyKey: key };
    }
    case 'bath': {
      onlyKeys(details, ['bathingMode']);
      const m = choice(details.bathingMode, BATH_MAP, 'INVALID_BATHING_MODE', 'スポンジか浴槽かを教えてください');
      return { eventType, details: m ? { bathingMode: m } : {}, idempotencyKey: key };
    }
    case 'vomit': {
      onlyKeys(details, ['amount']);
      const a = choice(details.amount, VOMIT_MAP, 'INVALID_VOMIT_AMOUNT', '量は、少量、中くらい、多め、のどれかで教えてください');
      return { eventType, details: a ? { amount: a } : {}, idempotencyKey: key };
    }
    case 'sleep_start':
    case 'sleep_end':
      onlyKeys(details, []);
      return { eventType, details: {}, idempotencyKey: key };
    default:
      throw bad('INVALID_EVENT_TYPE', '対応していない記録です');
  }
}

export type LastType = 'feeding' | 'pumping' | 'diaper' | 'bath' | 'vomit' | 'sleep';
export function parseLastType(v: string | null): LastType {
  if (v === 'feeding' || v === 'pumping' || v === 'diaper' || v === 'bath' || v === 'vomit' || v === 'sleep') return v;
  throw bad('INVALID_TYPE', '確認する記録の種類が正しくありません');
}
