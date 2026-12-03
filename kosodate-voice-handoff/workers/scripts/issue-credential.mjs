#!/usr/bin/env node
// 音声連携の認証情報を発行し、gitignore 済みの voice-clients.local.json に追記する。
// 秘密（端末トークン・連携コード・OAuth client secret）は一度だけ画面に表示し、ファイルにはハッシュのみ保存する。
//
//   node scripts/issue-credential.mjs siri  --id siri-papa --family <familyId> --child <childId> --recorder <uid> [--performer <uid>|none]
//   node scripts/issue-credential.mjs alexa --id alexa-home --family <familyId> --child <childId> --recorder <uid> --redirect <AlexaRedirectURL> [--redirect ...]
//   node scripts/issue-credential.mjs signing-key
//   node scripts/issue-credential.mjs rotate-siri  --id siri-papa     （同じ設定でトークンだけ再発行）
//   node scripts/issue-credential.mjs rotate-alexa-secret --id alexa-home （OAuth client secret だけ再発行）
//   node scripts/issue-credential.mjs revoke-alexa --id alexa-home    （generation を上げて全トークン失効）
//
// 反映: npx wrangler secret put VOICE_CLIENTS_JSON < voice-clients.local.json
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'voice-clients.local.json');
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const sha = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const b64url = (n) => randomBytes(n).toString('base64url');
// 読み間違えにくい文字（Crockford Base32 から I L O U を除く）
const ALPH = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
function linkCode() {
  const b = randomBytes(20); // 100 bit
  let s = '';
  for (let i = 0; i < 20; i++) s += ALPH[b[i] % 32];
  return s.match(/.{4}/g).join('-');
}

const [cmd, ...rest] = process.argv.slice(2);
const opts = {};
for (let i = 0; i < rest.length; i += 2) {
  const k = rest[i]?.replace(/^--/, '');
  if (!k) continue;
  if (k === 'redirect') (opts.redirect ??= []).push(rest[i + 1]);
  else opts[k] = rest[i + 1];
}
const need = (k) => {
  const v = opts[k];
  if (!v || !ID.test(v)) { console.error(`--${k} は英数字・_・- で指定してください`); process.exit(1); }
  return v;
};

const load = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : { clients: [] });
const save = (doc) => { fs.writeFileSync(FILE, JSON.stringify(doc, null, 2) + '\n', { mode: 0o600 }); };
const show = (title, lines) => {
  console.log(`\n=== ${title}（この表示は一度だけ。安全な場所へ控え、チャット等に貼らないこと）===`);
  for (const l of lines) console.log(l);
  console.log(`\n${path.basename(FILE)} を更新しました。反映: npx wrangler secret put VOICE_CLIENTS_JSON < ${path.basename(FILE)}`);
};

const doc = cmd === 'signing-key' ? null : load();
const base = () => {
  const id = need('id');
  if (doc.clients.some((c) => c.id === id)) { console.error(`id "${id}" は既にあります`); process.exit(1); }
  return { id, familyId: need('family'), childId: need('child'), recorderUid: need('recorder') };
};

switch (cmd) {
  case 'signing-key':
    console.log('\nTOKEN_SIGNING_KEY（npx wrangler secret put TOKEN_SIGNING_KEY に貼り付け）:');
    console.log(b64url(48));
    break;
  case 'siri': {
    const b = base();
    const token = `kvs_${b64url(32)}`; // 256 bit
    const entry = { ...b, kind: 'siri', tokenSha256: sha(token) };
    if (opts.performer === 'none') entry.performerUid = null;
    else if (opts.performer) entry.performerUid = need('performer');
    doc.clients.push(entry);
    save(doc);
    show(`Siri 端末トークン (${b.id})`, [token]);
    break;
  }
  case 'rotate-siri': {
    const c = doc.clients.find((x) => x.id === need('id') && x.kind === 'siri');
    if (!c) { console.error('該当する siri クライアントがありません'); process.exit(1); }
    const token = `kvs_${b64url(32)}`;
    c.tokenSha256 = sha(token);
    save(doc);
    show(`新しい Siri 端末トークン (${c.id})。反映した時点で古いトークンは使えなくなります`, [token]);
    break;
  }
  case 'alexa': {
    const b = base();
    const redirects = opts.redirect ?? [];
    if (!redirects.length || redirects.some((u) => !/^https:\/\/[^\s?#]+$/.test(u))) {
      console.error('--redirect に Alexa Developer Console の「Alexaのリダイレクト先URL」をすべて指定してください'); process.exit(1);
    }
    const code = linkCode();
    const clientId = `kosodate-${b64url(9)}`;
    const secret = b64url(32);
    doc.clients.push({
      ...b, kind: 'alexa', performerUid: null, linkCodeSha256: sha(code.replace(/-/g, '')),
      oauthClientId: clientId, oauthClientSecretSha256: sha(secret), redirectUris: redirects, generation: 1,
    });
    save(doc);
    show(`Alexa アカウントリンク (${b.id})`, [
      `連携コード（Alexa アプリの連携画面で入力）: ${code}`,
      `Developer Console > アカウントリンク > クライアントID: ${clientId}`,
      `Developer Console > アカウントリンク > クライアントシークレット: ${secret}`,
    ]);
    break;
  }
  case 'rotate-alexa-secret': {
    // クライアントシークレットだけを再発行する（クライアントID・連携コード・発行済みトークンはそのまま）
    const c = doc.clients.find((x) => x.id === need('id') && x.kind === 'alexa');
    if (!c) { console.error('該当する alexa クライアントがありません'); process.exit(1); }
    const secret = b64url(32);
    c.oauthClientSecretSha256 = sha(secret);
    save(doc);
    show(`Alexa クライアントシークレットを再発行 (${c.id})。反映した時点で古いシークレットは使えなくなります`, [
      `Developer Console > アカウントリンク > クライアントID: ${c.oauthClientId}`,
      `Developer Console > アカウントリンク > クライアントシークレット: ${secret}`,
    ]);
    break;
  }
  case 'revoke-alexa': {
    const c = doc.clients.find((x) => x.id === need('id') && x.kind === 'alexa');
    if (!c) { console.error('該当する alexa クライアントがありません'); process.exit(1); }
    c.generation = (c.generation ?? 1) + 1;
    const code = linkCode();
    c.linkCodeSha256 = sha(code.replace(/-/g, ''));
    save(doc);
    show(`Alexa 連携を失効 (${c.id}, generation=${c.generation})。再連携する場合の新しい連携コード`, [code]);
    break;
  }
  default:
    console.error('使い方はファイル先頭のコメントを参照してください');
    process.exit(1);
}
