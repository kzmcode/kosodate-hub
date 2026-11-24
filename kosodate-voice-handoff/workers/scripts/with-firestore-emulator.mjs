#!/usr/bin/env node
// Firestore エミュレータ（firebase CLI がキャッシュした jar）を起動してコマンドを実行する。
// firebase CLI 未導入でも、jar があれば動く。FIRESTORE_EMULATOR_JAR で場所を指定可。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = path.join(os.homedir(), '.cache/firebase/emulators');
const jar = process.env.FIRESTORE_EMULATOR_JAR
  ?? (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^cloud-firestore-emulator-.*\.jar$/.test(f)).sort().map((f) => path.join(dir, f)).pop() : undefined);
if (!jar) {
  console.error('Firestore emulator jar not found. Run `firebase setup:emulators:firestore` or set FIRESTORE_EMULATOR_JAR.');
  process.exit(2);
}
const port = process.env.VOICE_EMU_PORT ?? '8086';
const emu = spawn('java', ['-jar', jar, '--host', '127.0.0.1', '--port', port], { stdio: 'ignore' });
const stop = () => { try { emu.kill(); } catch { /* noop */ } };
process.on('exit', stop);

let up = false;
for (let i = 0; i < 60 && !up; i++) {
  try { up = (await fetch(`http://127.0.0.1:${port}/`)).ok; } catch { await new Promise((r) => setTimeout(r, 500)); }
}
if (!up) { console.error('emulator did not start'); stop(); process.exit(2); }

const [cmd, ...args] = process.argv.slice(2);
const child = spawn(cmd, args, { stdio: 'inherit', env: { ...process.env, FIRESTORE_EMULATOR_HOST: `127.0.0.1:${port}` } });
child.on('exit', (code) => { stop(); process.exit(code ?? 1); });
