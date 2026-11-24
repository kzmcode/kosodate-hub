#!/usr/bin/env python3
"""Validate handoff package structure and static JSON/YAML, without network."""
from pathlib import Path
import json
import sys

ROOT = Path(__file__).resolve().parent.parent
REQUIRED = [
    'README.md',
    'spec/openapi.yaml', 'spec/voice_examples.json',
    'siri/SHORTCUT_BUILD_GUIDE.md', 'siri/shortcut_request_examples.json',
    'workers/README.md', 'workers/package.json', 'workers/wrangler.jsonc',
    'workers/tsconfig.json', 'workers/.gitignore',
    'workers/.dev.vars.example', 'workers/src/index.ts',
    'workers/test/contract.test.mjs', 'workers/test/unit.test.ts', 'workers/test/emulator/voice.emu.test.ts',
    'workers/src/adapter.ts', 'workers/src/auth.ts', 'workers/src/oauth.ts', 'workers/scripts/issue-credential.mjs',
]
# alexa/ は開発中でリポジトリに含めていないことがある。あるときだけ検査する
ALEXA = ROOT / 'alexa'
if ALEXA.is_dir():
    REQUIRED += [
        'alexa/lambda/api.js', 'alexa/lambda/config.js', 'alexa/lambda/test/skill.test.js',
        'alexa/README.md', 'alexa/lambda/index.js', 'alexa/lambda/package.json',
        'alexa/skill-package/interactionModels/custom/ja-JP.json',
    ]

for relative in REQUIRED:
    file = ROOT / relative
    assert file.is_file(), f'missing: {relative}'
    assert file.stat().st_size > 0, f'empty: {relative}'
    if file.suffix == '.json':
        json.loads(file.read_text(encoding='utf-8'))

try:
    import yaml
    spec = yaml.safe_load((ROOT / 'spec/openapi.yaml').read_text(encoding='utf-8'))
    assert spec['openapi'].startswith('3.')
    for route in ['/healthz', '/v1/voice/events', '/v1/voice/last']:
        assert route in spec['paths'], route
    print('YAML: parsed successfully')
except ImportError:
    print('YAML: PyYAML unavailable, syntax not validated (not a failure)')

if ALEXA.is_dir():
    model = json.loads((ROOT / 'alexa/skill-package/interactionModels/custom/ja-JP.json').read_text(encoding='utf-8'))
    assert model['interactionModel']['languageModel']['invocationName']
    intent_names = [i['name'] for i in model['interactionModel']['languageModel']['intents']]
    for required_intent in ['RecordFeedingIntent', 'RecordDiaperIntent', 'StartSleepIntent', 'EndSleepIntent', 'GetLastFeedingIntent', 'GetLastDiaperIntent']:
        assert required_intent in intent_names, required_intent

worker = (ROOT / 'workers/src/index.ts').read_text(encoding='utf-8')
assert 'NOT_CONFIGURED' in worker, 'worker must fail closed when unconfigured'

# 秘密が紛れ込んでいないか（鍵・端末トークン・実際の client secret の形）
import re
SECRET_PATTERNS = [r'-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s]{100,}', r'kvs_[A-Za-z0-9_-]{43}\b', r'"private_key"\s*:']
for f in ROOT.rglob('*'):
    if not f.is_file() or 'node_modules' in f.parts or f.suffix not in {'.ts', '.js', '.mjs', '.json', '.jsonc', '.md', '.yaml'}:
        continue
    text = f.read_text(encoding='utf-8', errors='ignore')
    for pat in SECRET_PATTERNS:
        for m in re.finditer(pat, text):
            # テスト用の明らかな偽値（kvs_testtoken_ / kvs_wrongtoken_ 等）は許可
            assert re.match(r'kvs_(test|wrong|smoke)', m.group(0)), f'possible secret in {f.relative_to(ROOT)}'
if ALEXA.is_dir():
    alexa_cfg = (ROOT / 'alexa/lambda/config.js').read_text(encoding='utf-8')
    assert 'TOKEN' not in alexa_cfg.upper().replace('アクセストークン', ''), 'no tokens in Alexa config'

gitignore = (ROOT / 'workers/.gitignore').read_text(encoding='utf-8')
assert '.dev.vars' in gitignore

print(f'OK: {len(REQUIRED)} required files, valid JSON, fail-closed worker, no secrets found')
print('Note: No live cloud connection, credentials, skill build or end-to-end test performed.')
