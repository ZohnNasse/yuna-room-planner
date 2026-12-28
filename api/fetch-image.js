// Vercel 서버리스 함수: /api/fetch-image?url=...
// vercel.json의 rewrite로 /fetch-image → /api/fetch-image 매핑 (로컬 server.py와 동일 경로 유지)
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const MAX_IMG = 25 * 1024 * 1024;

async function fetchImage(url, depth) {
  depth = depth || 0;
  if (depth > 2) throw new Error('image chain too deep');
  const r = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': '*/*' }, redirect: 'follow' });
  if (!r.ok) throw new Error('upstream ' + r.status);
  const ctype = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const buf = Buffer.from(await r.arrayBuffer());
  if (buf.length > MAX_IMG) throw new Error('image too large (>25MB)');
  if (ctype.startsWith('image/')) return { data: buf, ctype };
  const html = buf.toString('utf8');
  const m = html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i)
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i)
    || html.match(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)/i);
  if (!m) throw new Error('no product image found (og:image/twitter:image 없음)');
  let img = m[1].replace(/&amp;/g, '&');
  if (img.startsWith('//')) img = 'https:' + img;
  return fetchImage(img, depth + 1);
}

module.exports = async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    const target = u.searchParams.get('url') || '';
    let p;
    try { p = new URL(target); } catch (e) { return res.status(422).send('invalid url'); }
    if (!['http:', 'https:'].includes(p.protocol) || !p.hostname) return res.status(422).send('invalid url');
    const out = await fetchImage(target);
    res.setHeader('Content-Type', out.ctype || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(200).send(out.data);
  } catch (e) {
    res.status(422).send('fetch failed: ' + e.message);
  }
};