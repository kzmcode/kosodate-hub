#!/usr/bin/env node
// T19 の事前計測: サービスアカウント JWT（RS256）署名と HMAC/SHA-256 の CPU 時間を Node の WebCrypto で測る。
// 使い捨ての鍵をその場で生成する（実鍵は使わない）。Workers 本番の CPU 時間はダッシュボードの
// 「CPU Time」で必ず確認すること（この値は目安）。
import { performance } from 'node:perf_hooks';
import { signServiceAccountJwt, _resetGoogleCache } from '../src/google.ts';
import { signToken, verifyToken } from '../src/tokens.ts';
import { sha256Hex } from '../src/util.ts';

const kp = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign']);
const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', kp.privateKey)).toString('base64');
const pem = `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

async function time(label, n, fn) {
  const t0 = performance.now(); const c0 = process.cpuUsage();
  for (let i = 0; i < n; i++) await fn(i);
  const c = process.cpuUsage(c0); const wall = performance.now() - t0;
  console.log(`${label.padEnd(44)} cpu ${((c.user + c.system) / 1000 / n).toFixed(3)} ms/op  wall ${(wall / n).toFixed(3)} ms/op`);
}
await time('RS256 JWT (鍵インポート込み・初回相当)', 50, async () => { _resetGoogleCache(); await signServiceAccountJwt('bench@example.iam.gserviceaccount.com', pem, 1); });
await time('RS256 JWT (鍵キャッシュ済み)', 200, () => signServiceAccountJwt('bench@example.iam.gserviceaccount.com', pem, 1));
const key = 'k'.repeat(40);
const tok = await signToken(key, { t: 'access', cid: 'c', gen: 1, exp: 9e9 });
await time('HMAC トークン検証', 2000, () => verifyToken(key, tok, 'access', 1));
await time('SHA-256 (Siri トークン照合)', 2000, (i) => sha256Hex(`kvs_${i}`));
