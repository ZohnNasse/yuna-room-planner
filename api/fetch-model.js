// Vercel 서버리스 함수: /api/fetch-model?url=... — 이케아 3D 모델(GLB)만 CORS 회피용으로 중계한다(호스트·확장자 제한)
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36';
const MAX = 30 * 1024 * 1024;
module.exports = async (req, res) => {
  try {
    const target = new URL(req.url, 'http://localhost').searchParams.get('url') || '';
    let p;
    try { p = new URL(target); } catch (e) { return res.status(422).json({ ok: false, error: 'invalid url' }); }
    if (p.protocol !== 'https:' || p.hostname !== 'web-api.ikea.com' || !/\.glb$/i.test(p.pathname)) return res.status(422).json({ ok: false, error: 'only ikea glb allowed' });
    const r = await fetch(target, { headers: { 'User-Agent': UA, 'Accept': '*/*' } });
    if (!r.ok) return res.status(422).json({ ok: false, error: 'upstream ' + r.status });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX) return res.status(422).json({ ok: false, error: 'model too large' });
    res.setHeader('Content-Type', 'model/gltf-binary');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.status(200).send(buf);
  } catch (e) {
    res.status(422).json({ ok: false, error: 'fetch failed: ' + e.message });
  }
};
