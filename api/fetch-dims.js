// Vercel 서버리스 함수: /api/fetch-dims?url=...
// 쇼핑몰 제품 페이지의 JSON-LD(schema.org Product)에서 치수(cm)를 추출한다.
// 실측 근거: 이케아 KR 상품 페이지는 초기 HTML의 ld+json에 depth/height/"39 cm" 형태 보유 (2026-12-28 KALLAX 203.518.84).
// vercel.json의 rewrite로 /fetch-dims → /api/fetch-dims 매핑 (로컬 server.py와 동일 경로 유지)
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const MAX_HTML = 3 * 1024 * 1024;

function num(v) {
  if (v == null) return null;
  if (typeof v === 'object') {
    if (v['@value'] != null) v = v['@value'];
    else if (v.value != null) v = v.value;
    else return null;
  }
  const m = String(v).match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return n > 0 && n < 3000 ? Math.round(n * 10) / 10 : null;
}

function findProduct(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const x of node) { const r = findProduct(x); if (r) return r; }
    return null;
  }
  const t = node['@type'];
  const types = Array.isArray(t) ? t : [t];
  if (types.some(x => String(x).toLowerCase() === 'product')) return node;
  for (const k of ['mainEntity', 'itemListElement', '@graph', 'product', 'item']) {
    if (node[k]) { const r = findProduct(node[k]); if (r) return r; }
  }
  return null;
}

function firstNum(obj, keys) {
  for (const k of keys) { const n = num(obj[k]); if (n != null) return n; }
  return null;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  try {
    const u = new URL(req.url, 'http://localhost');
    const target = u.searchParams.get('url') || '';
    let p;
    try { p = new URL(target); } catch (e) { return res.status(422).json({ ok: false, error: 'invalid url' }); }
    if (!['http:', 'https:'].includes(p.protocol) || !p.hostname) return res.status(422).json({ ok: false, error: 'invalid url' });

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    let html;
    try {
      const r = await fetch(target, { headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*' }, redirect: 'follow', signal: ctrl.signal });
      if (!r.ok) return res.status(422).json({ ok: false, error: 'upstream ' + r.status });
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_HTML) return res.status(422).json({ ok: false, error: 'page too large' });
      html = buf.toString('utf8');
    } finally { clearTimeout(timer); }

    const blocks = html.match(/<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi) || [];
    for (const b of blocks) {
      const inner = b.replace(/^<script[^>]*>/i, '').replace(/<\/script>$/i, '');
      let data;
      try { data = JSON.parse(inner); } catch (e) { continue; }
      const prod = findProduct(data);
      if (!prod) continue;
      const w = firstNum(prod, ['width', 'Width']);
      const d = firstNum(prod, ['depth', 'Depth']);
      const h = firstNum(prod, ['height', 'Height']);
      if (w == null && d == null && h == null) continue;
      return res.status(200).json({
        ok: true,
        name: typeof prod.name === 'string' ? prod.name.slice(0, 80) : null,
        color: typeof prod.color === 'string' ? prod.color : null,
        brand: prod.brand && typeof prod.brand.name === 'string' ? prod.brand.name : null,
        w, d, h,
      });
    }
    return res.status(422).json({ ok: false, error: 'no structured dimensions on this page (JSON-LD Product 없음)' });
  } catch (e) {
    res.status(422).json({ ok: false, error: 'fetch failed: ' + e.message });
  }
};