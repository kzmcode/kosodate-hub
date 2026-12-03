'use strict';
/** Worker API クライアント（Node 標準 https のみ。Alexa-hosted の Node バージョン差に依存しない） */
const https = require('https');
const crypto = require('crypto');

/** Alexa の requestId から安定した UUID 形式の冪等キーを作る（同じリクエストの再送は同じキー） */
function idempotencyKeyFor(requestId) {
  const h = crypto.createHash('sha256').update(`alexa:${requestId}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

function httpsTransport({ method, url, headers, body, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, timeout: timeoutMs }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { data += c; if (data.length > 65536) req.destroy(new Error('too large')); });
      res.on('end', () => resolve({ status: res.statusCode, text: data }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

/**
 * 呼び出し結果: { kind: 'ok', status, json } | { kind: 'http', status, json } | { kind: 'network' }
 * ネットワーク障害・5xx は同じ冪等キーで 1 回だけ再送する（Alexa の応答期限 8 秒に収める）。
 */
async function callWorker({ baseUrl, accessToken, method, path, body, transport = httpsTransport, timeoutMs = 2800 }) {
  const headers = { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' };
  let payload;
  if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = Buffer.byteLength(payload);
  }
  let last = { kind: 'network' };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await transport({ method, url: `${baseUrl}${path}`, headers, body: payload, timeoutMs });
      let json = null;
      try { json = JSON.parse(r.text); } catch (_) { /* 非 JSON */ }
      if (r.status >= 200 && r.status < 300 && json && json.ok === true) return { kind: 'ok', status: r.status, json };
      last = { kind: 'http', status: r.status, json };
      if (r.status < 500) return last; // 4xx は再送しない
    } catch (_) {
      last = { kind: 'network' };
    }
  }
  return last;
}

module.exports = { callWorker, idempotencyKeyFor, httpsTransport };
