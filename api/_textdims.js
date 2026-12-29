// 상품 페이지 본문(및 페이지에 박힌 JSON 문자열)에서 "가로×세로×높이" 치수를 찾아 cm로 돌려준다 — JSON-LD가 없는 쇼핑몰용
// 순서 가정: 한국 쇼핑몰 관례대로 가로(폭)×세로(깊이)×높이. W/D/H 라벨이 있으면 라벨을 따른다.
function toCm(v, unit, ctxMm) {
  const n = parseFloat(v);
  if (!(n > 0)) return null;
  const u = (unit || '').toLowerCase();
  const cm = u === 'mm' || (!u && ctxMm) ? n / 10 : u === 'm' ? n * 100 : n;
  return cm > 0 && cm < 1000 ? Math.round(cm * 10) / 10 : null;
}
function textDims(html) {
  let t = html.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/&times;|&#215;/g, '×').replace(/\s+/g, ' ');
  const N = '(\\d{1,4}(?:\\.\\d{1,2})?)', U = '\\s*(mm|cm|m)?';
  // 1) 라벨형: W500 × D300 × H900mm / 가로 50 세로 30 높이 90cm / 폭50 깊이30 높이90
  const lab = new RegExp(`(?:W|가로|폭|너비)\\s*[:：]?\\s*${N}${U}[^\\d]{0,12}?(?:D|세로|깊이)\\s*[:：]?\\s*${N}${U}[^\\d]{0,12}?(?:H|높이)\\s*[:：]?\\s*${N}${U}`, 'i');
  let m = t.match(lab);
  if (m) {
    const unit = m[8] || m[6] || m[4] || m[2];
    const big = [m[1], m[3], m[5]].some(x => parseFloat(x) > 300);
    const r = { w: toCm(m[1], m[2] || unit, big), d: toCm(m[3], m[4] || unit, big), h: toCm(m[5], m[6] || unit, big) };
    if (r.w && r.d && r.h) return Object.assign(r, { src: 'label' });
  }
  // 2) 곱셈형: (크기|사이즈|규격|치수|size) 근처의 A×B×C
  const mul = new RegExp(`(크기|사이즈|규격|치수|외경|제품\\s*크기|size|dimension)[^\\d]{0,30}?${N}${U}\\s*[x×X*]\\s*${N}${U}\\s*[x×X*]\\s*${N}${U}`, 'i');
  m = t.match(mul);
  if (m) {
    const unit = m[7] || m[5] || m[3];
    const big = [m[2], m[4], m[6]].some(x => parseFloat(x) > 300);
    const r = { w: toCm(m[2], m[3] || unit, big), d: toCm(m[4], m[5] || unit, big), h: toCm(m[6], m[7] || unit, big) };
    if (r.w && r.d && r.h) return Object.assign(r, { src: 'size' });
  }
  return null;
}
function ogTitle(html) {
  const m = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i) || html.match(/<title>([^<]+)<\/title>/i);
  return m ? m[1].replace(/&amp;/g, '&').trim().slice(0, 80) : null;
}
module.exports = { textDims, ogTitle };
