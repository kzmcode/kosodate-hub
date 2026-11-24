import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('voice example contract includes core actions', () => {
  const examples = JSON.parse(fs.readFileSync(path.join(root, 'spec/voice_examples.json'), 'utf8'));
  assert.equal(examples.locale, 'ja-JP');
  const types = new Set(examples.cases.map(x => x.request?.eventType).filter(Boolean));
  for (const x of ['feeding', 'diaper', 'sleep_start', 'sleep_end']) {
    assert.ok(types.has(x), `missing ${x}`);
  }
});

const alexaModel = path.join(root, 'alexa/skill-package/interactionModels/custom/ja-JP.json');

// alexa/ は開発中でリポジトリに含めていないことがある
test('Alexa sample model defines Japanese intents', { skip: !fs.existsSync(alexaModel) && 'alexa/ がない' }, () => {
  const model = JSON.parse(fs.readFileSync(alexaModel, 'utf8'));
  const names = new Set(model.interactionModel.languageModel.intents.map(x => x.name));
  for (const intent of ['RecordFeedingIntent', 'RecordDiaperIntent', 'StartSleepIntent', 'EndSleepIntent', 'GetLastFeedingIntent']) {
    assert.ok(names.has(intent), `missing ${intent}`);
  }
});
