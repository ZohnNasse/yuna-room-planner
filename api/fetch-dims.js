// Vercel 서버리스 함수: /api/fetch-dims?url=...
// 쇼핑몰 제품 페이지의 JSON-LD(schema.org Product)에서 치수(cm)를 추출한다.
// 실측 근거: 이케아 KR 상품 페이지는 초기 HTML의 ld+json에 depth/height/"39 cm" 형태 보유 (2026-12-28 KALLAX 203.518.84).
// vercel.json의 rewrite로 /fetch-dims → /api/fetch-dims 매핑 (로컬 server.py와 동일 경로 유지)
const { textDims, ogTitle } = require('./_textdims.js');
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

// 이케아 제품이면 3D 모델(GLB) URL을 찾는다: 페이지 HTML에 박힌 dimma URL → 없으면 rotera 리소스 JSON. 실패해도 치수 응답엔 영향 없음
const GLB_RE = /https:\/\/web-api\.ikea\.com\/dimma\/assets\/[^"'\s\\]+?\.glb(?:\?[^"'\s\\]*)?/;
async function ikeaModel(html, pageUrl) {
  if (!/(^|\.)ikea\.com$/i.test(pageUrl.hostname)) return null;
  const m = html.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').match(GLB_RE);
  if (m) return m[0];
  const no = (pageUrl.pathname.match(/[sS]?(\d{8})\/?$/) || [])[1];
  if (!no) return null;
  try {
    const r = await fetch(`https://www.ikea.com/global/assets/rotera/resources/${no}.json`, { headers: { 'User-Agent': UA, 'Accept': '*/*' } });
    if (!r.ok) return null;
    const j = JSON.stringify(await r.json()).replace(/\\\//g, '/');
    const g = j.match(GLB_RE) || j.match(/https:[^"\s]+?\.glb[^"\s]*/);
    return g ? g[0] : null;
  } catch (e) { return null; }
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
    const model = await ikeaModel(html, p);
    const send = (code, obj) => res.status(code).json(model ? Object.assign(obj, { model }) : obj);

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
      if (w == null || d == null || h == null) { // 일부만 있으면 본문에서 보충
        const t = textDims(html);
        if (t) return send(200, { ok: true, name: typeof prod.name === 'string' ? prod.name.slice(0, 80) : null, w: w ?? t.w, d: d ?? t.d, h: h ?? t.h, src: 'jsonld+' + t.src });
      }
      return send(200, {
        ok: true,
        name: typeof prod.name === 'string' ? prod.name.slice(0, 80) : null,
        color: typeof prod.color === 'string' ? prod.color : null,
        brand: prod.brand && typeof prod.brand.name === 'string' ? prod.brand.name : null,
        w, d, h,
      });
    }
    const t = textDims(html); // JSON-LD가 없으면 본문 표기(W×D×H, 가로·세로·높이, 사이즈 A×B×C)에서 찾음
    if (t) return send(200, { ok: true, name: ogTitle(html), w: t.w, d: t.d, h: t.h, src: t.src });
    return send(422, { ok: false, error: 'no dimensions found on this page (JSON-LD·본문 치수 표기 없음)' });
  } catch (e) {
    res.status(422).json({ ok: false, error: 'fetch failed: ' + e.message });
  }
};