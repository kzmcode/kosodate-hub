#!/usr/bin/env node
// workerd（wrangler dev）+ Firestore エミュレータでの実行確認。npm run test:emu と同じく jar を使う。
// 使い方: node scripts/with-firestore-emulator.mjs node scripts/smoke-wrangler-dev.mjs
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';

const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = 'demo-voice-smoke';
const token = `kvs_smoke_${randomUUID()}`;
const clients = { clients: [{ id: 'siri-smoke', kind: 'siri', tokenSha256: createHash('sha256').update(token).digest('hex'), familyId: 'famS', childId: 'childS', recorderUid: 'uidS' }] };
const base = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
const put = (p, fields) => fetch(`${base}/${p}`, { method: 'PATCH', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields }) });
await put('families/famS', { status: { stringValue: 'active' } });
await put('families/famS/members/uidS', { status: { stringValue: 'active' } });
await put('families/famS/children/childS', { nickname: { stringValue: 'S' } });

const port = '8799';
const vars = { FIREBASE_PROJECT_ID: project, FIRESTORE_EMULATOR_HOST: host, VOICE_CLIENTS_JSON: JSON.stringify(clients) };
const args = ['wrangler', 'dev', '--port', port, '--ip', '127.0.0.1', ...Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`])];
const dev = spawn('npx', args, { stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
dev.stdout.on('data', (d) => { out += d; });
dev.stderr.on('data', (d) => { out += d; });
const url = `http://127.0.0.1:${port}`;
let up = false;
for (let i = 0; i < 60 && !up; i++) { try { up = (await fetch(`${url}/healthz`)).ok; } catch { await new Promise((r) => setTimeout(r, 1000)); } }
const results = [];
try {
  if (!up) throw new Error(`wrangler dev did not start\n${out.slice(-2000)}`);
  const key = randomUUID();
  const body = JSON.stringify({ eventType: 'feeding', details: { feedingMode: 'formula', amountMl: 120 }, idempotencyKey: key });
  const h = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const r1 = await fetch(`${url}/v1/voice/events`, { method: 'POST', headers: h, body });
  results.push(['POST 新規', r1.status, (await r1.json()).message]);
  const r2 = await fetch(`${url}/v1/voice/events`, { method: 'POST', headers: h, body });
  results.push(['POST 再送', r2.status, (await r2.json()).message]);
  const r3 = await fetch(`${url}/v1/voice/last?type=feeding`, { headers: h });
  results.push(['GET last', r3.status, (await r3.json()).message]);
  const r4 = await fetch(`${url}/v1/voice/last?type=feeding`);
  results.push(['GET 認証なし', r4.status, (await r4.json()).error.code]);
} finally {
  dev.kill('SIGINT');
}
for (const r of results) console.log(r.join(' | '));
const ok = results.map((r) => r[1]).join(',') === '201,200,200,401';
console.log(ok ? 'SMOKE OK' : 'SMOKE FAILED');
process.exit(ok ? 0 : 1);
