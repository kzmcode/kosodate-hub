'use strict';
/**
 * Kosodate Hub Alexa スキル（ja-JP / Alexa-hosted）
 * - 認証: Alexa アカウントリンクのアクセストークン（handlerInput の System.user.accessToken）を Worker へ転送する。
 *   このソースには秘密を一切置かない。
 * - skillId を ASK SDK で検証する（withSkillId）。未設定なら外部へ通信しない。
 * - 共用 Echo のため、記録の実施者は Worker 側で「実施者未確認」になる。発話者を本人扱いしない。
 */
const Alexa = require('ask-sdk-core');
const defaultConfig = require('./config');
const { callWorker, idempotencyKeyFor } = require('./api');

const MAX_ML = 500; // 既存 PWA / Worker と同じ上限
const MAX_BREAST_MIN = 120; // 片側の上限（Rules: leftSeconds/rightSeconds 0..7200）
const REPROMPT = 'ほかに記録はありますか？';
const HELP = 'ミルク120ミリ、母乳 左10分 右5分、搾乳60ミリ、おむつ、うんち、沐浴した、吐いた、寝たよ、起きたよ、最後のミルクはいつ、などと話してください。';

const isConfigured = (c) => /^amzn1\.ask\.skill\.[0-9a-f-]+$/.test(c.SKILL_ID) && /^https:\/\/[^\s/?#]+$/.test(c.WORKER_BASE_URL);
const isIntent = (h, ...names) => Alexa.getRequestType(h.requestEnvelope) === 'IntentRequest' && names.includes(Alexa.getIntentName(h.requestEnvelope));
const accessTokenOf = (h) => Alexa.getAccountLinkingAccessToken(h.requestEnvelope);
const isNewSession = (h) => !!(h.requestEnvelope.session && h.requestEnvelope.session.new);

/** 起動して続けて話している時は会話を続け、ワンショット（「〜で、ミルク120ミリ」）では終える */
function finish(h, speech) {
  if (isNewSession(h)) return h.responseBuilder.speak(speech).withShouldEndSession(true).getResponse();
  return h.responseBuilder.speak(`${speech}。${REPROMPT}`).reprompt(REPROMPT).getResponse();
}

function linkAccount(h) {
  return h.responseBuilder
    .speak('アカウント連携が必要です。Alexaアプリに表示されたカードから連携してください。')
    .withLinkAccountCard()
    .withShouldEndSession(true)
    .getResponse();
}

/** Worker の結果を読み上げに変える。成功を偽らない */
function speechFor(h, r, isWrite) {
  if (r.kind === 'ok') return finish(h, r.json.message);
  if (r.kind === 'http' && r.status === 401) return linkAccount(h);
  const msg = r.kind === 'http' && r.json && r.json.error && typeof r.json.error.message === 'string' ? r.json.error.message : null;
  if (r.kind === 'http' && r.status < 500 && msg) return finish(h, msg);
  if (r.kind === 'network' && isWrite) {
    // 送信後に応答が途絶えた場合は保存されたか分からない
    return h.responseBuilder.speak('通信がうまくいかず、記録できたか確認できませんでした。アプリで確認してください。').withShouldEndSession(true).getResponse();
  }
  return h.responseBuilder.speak(isWrite ? '保存できませんでした。記録は保存されていません。' : '確認できませんでした。少ししてからもう一度試してください。')
    .withShouldEndSession(true).getResponse();
}

function slotValue(h, name) {
  const s = Alexa.getSlot(h.requestEnvelope, name);
  return s && typeof s.value === 'string' && s.value !== '?' ? s.value : null;
}

/** 「100ミリ」「百二十」「10分」「ゼロ」などの発話テキストを整数に。読めなければ NaN（Worker の validate.ts と同じ規則） */
const KANJI_DIGIT = { '〇': 0, '零': 0, '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
function kanjiNumber(t) {
  if (!/^[〇零一二三四五六七八九十百]+$/.test(t)) return NaN;
  let total = 0, cur = -1;
  for (const ch of t) {
    if (ch === '百' || ch === '十') { total += (cur < 0 ? 1 : cur) * (ch === '百' ? 100 : 10); cur = -1; }
    else { if (cur >= 0) return NaN; cur = KANJI_DIGIT[ch]; }
  }
  return total + (cur < 0 ? 0 : cur);
}
const ML_SUFFIX = /(ミリリットル|みりりっとる|ミリ|みり|ml|cc|シーシー)$/i;
const MINUTE_SUFFIX = /(分間|分|ふん|ぷん)$/;
function parseSpokenNumber(raw, suffix) {
  const t = raw.normalize('NFKC').replace(/\s+/g, '').replace(suffix, '');
  if (/^\d+$/.test(t)) return Number(t);
  if (/^(ゼロ|ぜろ|れい|なし|無し)$/.test(t)) return 0;
  return kanjiNumber(t);
}

/** カスタムスロットのエンティティ解決 ID（wet/dirty/both） */
function resolvedId(h, name) {
  const s = Alexa.getSlot(h.requestEnvelope, name);
  const rpa = s && s.resolutions && s.resolutions.resolutionsPerAuthority;
  if (!Array.isArray(rpa)) return null;
  for (const a of rpa) {
    if (a.status && a.status.code === 'ER_SUCCESS_MATCH' && a.values && a.values[0]) return a.values[0].value.id;
  }
  return null;
}

/** 聞き返し（同じスロットは 2 回まで。3 回目は終了して保存しない） */
function elicit(h, slot, speech) {
  const attrs = h.attributesManager.getSessionAttributes();
  const k = `elicit_${slot}`;
  attrs[k] = (attrs[k] || 0) + 1;
  h.attributesManager.setSessionAttributes(attrs);
  if (attrs[k] > 2) {
    attrs[k] = 0;
    return h.responseBuilder.speak('うまく聞き取れませんでした。記録はしていません。もう一度最初からお願いします。').withShouldEndSession(true).getResponse();
  }
  const intent = h.requestEnvelope.request.intent;
  return h.responseBuilder.speak(speech).reprompt(speech).addElicitSlotDirective(slot, intent).getResponse();
}

function createSkill({ config = defaultConfig, transport } = {}) {
  /** 送信したら聞き返しの回数をリセットする（同じ会話の次の記録に持ち越さない） */
  const resetElicit = (h) => {
    const a = h.attributesManager.getSessionAttributes();
    for (const k of Object.keys(a)) if (k.startsWith('elicit_')) delete a[k];
    h.attributesManager.setSessionAttributes(a);
  };
  const post = (h, body) => (resetElicit(h), callWorker({
    baseUrl: config.WORKER_BASE_URL, accessToken: accessTokenOf(h), method: 'POST', path: '/v1/voice/events',
    body: { ...body, idempotencyKey: idempotencyKeyFor(h.requestEnvelope.request.requestId) }, transport,
  }));
  const get = (h, type) => callWorker({ baseUrl: config.WORKER_BASE_URL, accessToken: accessTokenOf(h), method: 'GET', path: `/v1/voice/last?type=${type}`, transport });

  const NotConfiguredHandler = {
    canHandle: () => !isConfigured(config),
    handle: (h) => h.responseBuilder.speak('このスキルの設定がまだ完了していません。記録はしていません。').withShouldEndSession(true).getResponse(),
  };

  const LaunchRequestHandler = {
    canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'LaunchRequest',
    handle: (h) => {
      if (!accessTokenOf(h)) return linkAccount(h);
      return h.responseBuilder.speak(`育児記録です。${HELP}`).reprompt('何を記録しますか？').getResponse();
    },
  };

  /** ミルク・搾母乳・搾乳（量で記録するもの） */
  const AMOUNT_INTENTS = {
    RecordFeedingIntent: (ml) => ({ eventType: 'feeding', details: { feedingMode: 'formula', amountMl: ml } }),
    RecordExpressedMilkIntent: (ml) => ({ eventType: 'feeding', details: { feedingMode: 'expressed_milk', amountMl: ml } }),
    RecordPumpingIntent: (ml) => ({ eventType: 'pumping', details: { amountMl: ml } }),
  };
  const AMOUNT_PROMPT = { RecordFeedingIntent: 'ミルクは何ミリですか？', RecordExpressedMilkIntent: '搾母乳は何ミリですか？', RecordPumpingIntent: '何ミリ搾りましたか？' };
  const AmountIntentHandler = {
    canHandle: (h) => isIntent(h, ...Object.keys(AMOUNT_INTENTS)),
    async handle(h) {
      if (!accessTokenOf(h)) return linkAccount(h);
      const name = Alexa.getIntentName(h.requestEnvelope);
      const raw = slotValue(h, 'amountMl');
      if (raw === null) return elicit(h, 'amountMl', AMOUNT_PROMPT[name]);
      const ml = parseSpokenNumber(raw, ML_SUFFIX);
      if (!Number.isInteger(ml) || ml < 1 || ml > MAX_ML) return elicit(h, 'amountMl', `1から${MAX_ML}ミリのあいだで、何ミリか教えてください。`);
      return speechFor(h, await post(h, AMOUNT_INTENTS[name](ml)), true);
    },
  };

  /** 母乳: 左右の分。両方なければ左→右の順に聞く。片方だけ言われたらもう片方は 0 分 */
  const minutesOk = (v) => Number.isInteger(v) && v >= 0 && v <= MAX_BREAST_MIN;
  const RecordBreastIntentHandler = {
    canHandle: (h) => isIntent(h, 'RecordBreastIntent'),
    async handle(h) {
      if (!accessTokenOf(h)) return linkAccount(h);
      const attrs = h.attributesManager.getSessionAttributes();
      const lRaw = slotValue(h, 'leftMin'), rRaw = slotValue(h, 'rightMin');
      if (lRaw === null && rRaw === null) return elicit(h, 'leftMin', '左は何分ですか？していなければ、ゼロと言ってください。');
      const l = lRaw === null ? 0 : parseSpokenNumber(lRaw, MINUTE_SUFFIX);
      if (!minutesOk(l)) return elicit(h, 'leftMin', `左は0から${MAX_BREAST_MIN}分のあいだで、何分か教えてください。`);
      // 左を聞き返して答えてもらった流れなら、右も聞く
      if (rRaw === null && attrs.elicit_leftMin) return elicit(h, 'rightMin', '右は何分ですか？していなければ、ゼロと言ってください。');
      const r = rRaw === null ? 0 : parseSpokenNumber(rRaw, MINUTE_SUFFIX);
      if (!minutesOk(r)) return elicit(h, 'rightMin', `右は0から${MAX_BREAST_MIN}分のあいだで、何分か教えてください。`);
      if (l + r === 0) return h.responseBuilder.speak('左右とも0分なので、記録はしていません。').withShouldEndSession(true).getResponse();
      return speechFor(h, await post(h, { eventType: 'feeding', details: { feedingMode: 'breast', leftMin: l, rightMin: r } }), true);
    },
  };

  const RecordDiaperIntentHandler = {
    canHandle: (h) => isIntent(h, 'RecordDiaperIntent'),
    async handle(h) {
      if (!accessTokenOf(h)) return linkAccount(h);
      const kind = resolvedId(h, 'diaperKind');
      if (!['wet', 'dirty', 'both'].includes(kind)) return elicit(h, 'diaperKind', 'おしっこ、うんち、両方の、どれですか？');
      return speechFor(h, await post(h, { eventType: 'diaper', details: { diaperKind: kind } }), true);
    },
  };

  /** 沐浴・吐いた: 詳細は任意（言われなければ聞き返さずに記録する） */
  const OptionalDetailHandler = {
    canHandle: (h) => isIntent(h, 'RecordBathIntent', 'RecordVomitIntent'),
    async handle(h) {
      if (!accessTokenOf(h)) return linkAccount(h);
      if (Alexa.getIntentName(h.requestEnvelope) === 'RecordBathIntent') {
        const m = resolvedId(h, 'bathingMode');
        return speechFor(h, await post(h, { eventType: 'bath', details: m ? { bathingMode: m } : {} }), true);
      }
      const a = resolvedId(h, 'vomitAmount');
      return speechFor(h, await post(h, { eventType: 'vomit', details: a ? { amount: a } : {} }), true);
    },
  };

  const SleepIntentHandler = {
    canHandle: (h) => isIntent(h, 'StartSleepIntent', 'EndSleepIntent'),
    async handle(h) {
      if (!accessTokenOf(h)) return linkAccount(h);
      const eventType = Alexa.getIntentName(h.requestEnvelope) === 'StartSleepIntent' ? 'sleep_start' : 'sleep_end';
      return speechFor(h, await post(h, { eventType, details: {} }), true);
    },
  };

  const LastIntentHandler = {
    canHandle: (h) => isIntent(h, 'GetLastFeedingIntent', 'GetLastPumpingIntent', 'GetLastDiaperIntent', 'GetLastBathIntent', 'GetLastVomitIntent', 'GetSleepStatusIntent'),
    async handle(h) {
      if (!accessTokenOf(h)) return linkAccount(h);
      const type = { GetLastFeedingIntent: 'feeding', GetLastPumpingIntent: 'pumping', GetLastDiaperIntent: 'diaper', GetLastBathIntent: 'bath', GetLastVomitIntent: 'vomit', GetSleepStatusIntent: 'sleep' }[Alexa.getIntentName(h.requestEnvelope)];
      return speechFor(h, await get(h, type), false);
    },
  };

  const HelpHandler = {
    canHandle: (h) => isIntent(h, 'AMAZON.HelpIntent'),
    handle: (h) => h.responseBuilder.speak(HELP).reprompt('何を記録しますか？').getResponse(),
  };

  const StopHandler = {
    canHandle: (h) => isIntent(h, 'AMAZON.CancelIntent', 'AMAZON.StopIntent', 'AMAZON.NavigateHomeIntent'),
    handle: (h) => h.responseBuilder.speak('おしまいにします。').withShouldEndSession(true).getResponse(),
  };

  const SessionEndedHandler = {
    canHandle: (h) => Alexa.getRequestType(h.requestEnvelope) === 'SessionEndedRequest',
    handle: (h) => h.responseBuilder.getResponse(),
  };

  const FallbackHandler = {
    canHandle: (h) => isIntent(h, 'AMAZON.FallbackIntent'),
    handle: (h) => h.responseBuilder.speak(`すみません、わかりませんでした。${HELP}`).reprompt('何を記録しますか？').getResponse(),
  };

  const ErrorHandler = {
    canHandle: () => true,
    handle(h, error) {
      // 発話内容・トークンはログに出さない
      console.log(JSON.stringify({ level: 'error', name: error && error.name }));
      return h.responseBuilder.speak('処理できませんでした。記録は保存されていません。').withShouldEndSession(true).getResponse();
    },
  };

  const builder = Alexa.SkillBuilders.custom()
    .addRequestHandlers(
      NotConfiguredHandler, LaunchRequestHandler, AmountIntentHandler, RecordBreastIntentHandler, RecordDiaperIntentHandler, OptionalDetailHandler,
      SleepIntentHandler, LastIntentHandler, HelpHandler, StopHandler, SessionEndedHandler, FallbackHandler,
    )
    .addErrorHandlers(ErrorHandler);
  // skillId 検証（Alexa 以外・他スキルからの呼出しを拒否）。未設定時は NotConfiguredHandler が通信せず応答する
  if (isConfigured(config)) builder.withSkillId(config.SKILL_ID);
  return builder;
}

exports.createSkill = createSkill;
exports.handler = createSkill().lambda();
