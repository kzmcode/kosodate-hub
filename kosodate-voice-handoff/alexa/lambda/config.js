'use strict';
/**
 * Alexa-hosted スキルの設定。**公開情報だけ**を置く（このファイルは CodeCommit に履歴が残る）。
 * - トークン・client secret・連携コードは絶対に書かない。Worker への認証は Alexa アカウントリンクの
 *   アクセストークン（リクエストごとに Alexa が付与）を使う。
 * - 値が既定（REPLACE_ME）のままなら、スキルは外部へ一切通信しない（fail-closed）。
 */
module.exports = {
  /** Developer Console の「スキルID」（amzn1.ask.skill.…）。公開情報 */
  SKILL_ID: 'amzn1.ask.skill.b05c93d4-2b03-47df-bba8-229adb70972c',
  /** デプロイした Worker の URL（https://…workers.dev、末尾 / なし）。公開情報 */
  WORKER_BASE_URL: 'https://kosodate-voice-api.kzm-suzuki.workers.dev',
};
