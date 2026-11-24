// isolate 内メモリの簡易レート制限（ベストエフォート）。
// Workers Free で KV/DO を使わずに連打・総当たりを抑える目的。isolate が複数あると上限は緩くなる。
const buckets = new Map<string, number[]>();

export function allow(key: string, max: number, windowMs: number, now = Date.now()): boolean {
  const list = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= max) {
    buckets.set(key, list);
    return false;
  }
  list.push(now);
  buckets.set(key, list);
  if (buckets.size > 5000) buckets.clear(); // メモリ保護
  return true;
}

export function _resetRateLimit(): void {
  buckets.clear();
}
