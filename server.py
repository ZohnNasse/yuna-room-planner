#!/usr/bin/env python3
"""유나 방 배치기 서버 — 정적 파일 + 제품 이미지 프록시.

실행: python3 /Users/zohn/WorkSpace/yuna-room-planner/server.py
포트: 8791 (기존 http.server 자리)

/fetch-image?url=<페이지 또는 이미지 URL>
  - 페이지면 og:image / twitter:image 추출 후 이미지 다운로드
  - 직접 이미지 URL이면 그대로 중계 (CORS 회피)
  - 사설 IP/loopback 타격 금지 (SSRF 가드)
"""
import http.server
import socketserver
import urllib.request
import re
import ipaddress
import socket
import ssl
from urllib.parse import urlparse, parse_qs

PORT = 8791
ROOT = '/Users/zohn/WorkSpace/yuna-room-planner'
UA = ('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36')
MAX_IMG = 25 * 1024 * 1024


def safe_url(u):
    try:
        p = urlparse(u)
    except Exception:
        return False
    if p.scheme not in ('http', 'https') or not p.hostname:
        return False
    try:
        infos = socket.getaddrinfo(p.hostname, None)
    except Exception:
        return False
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved:
            return False
    return True


def fetch(url, depth=0):
    """(bytes, content_type) 반환. 페이지면 og:image 추출 후 재귀 다운로드."""
    if depth > 2:
        raise ValueError('image chain too deep')
    req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': '*/*'})
    ctx = ssl.create_default_context()
    with urllib.request.urlopen(req, timeout=12, context=ctx) as r:
        ctype = (r.headers.get('Content-Type') or '').split(';')[0].strip().lower()
        data = r.read(MAX_IMG + 1)
        if len(data) > MAX_IMG:
            raise ValueError('image too large (>25MB)')
        if ctype.startswith('image/'):
            return data, ctype
        html = data.decode('utf-8', 'ignore')
        m = (re.search(r'<meta[^>]+property=["\']og:image["\'][^>]+content=["\']([^"\']+)', html, re.I)
             or re.search(r'<meta[^>]+content=["\']([^"\']+)["\'][^>]+property=["\']og:image["\']', html, re.I)
             or re.search(r'<meta[^>]+name=["\']twitter:image["\'][^>]+content=["\']([^"\']+)', html, re.I))
        if not m:
            raise ValueError('no product image found (og:image/twitter:image 없음)')
        img_url = m.group(1).replace('&amp;', '&')
        if img_url.startswith('//'):
            img_url = 'https:' + img_url
        return fetch(img_url, depth + 1)


def extract_dims(html):
    """JSON-LD Product 블록에서 치수(cm) 추출. {name,w,d,h,color} 또는 None."""
    import json as _json
    blocks = re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>([\s\S]*?)</script>', html, re.I)

    def find_product(node):
        if isinstance(node, list):
            for x in node:
                r = find_product(x)
                if r:
                    return r
            return None
        if not isinstance(node, dict):
            return None
        t = node.get('@type')
        types = t if isinstance(t, list) else [t]
        if any(str(x).lower() == 'product' for x in types if x):
            return node
        for k in ('mainEntity', 'itemListElement', '@graph', 'product', 'item'):
            if node.get(k):
                r = find_product(node[k])
                if r:
                    return r
        return None

    def num(v):
        if v is None:
            return None
        if isinstance(v, dict):
            v = v.get('@value', v.get('value'))
        if v is None:
            return None
        m = re.search(r'(\d+(?:\.\d+)?)', str(v))
        if not m:
            return None
        n = float(m.group(1))
        return round(n, 1) if 0 < n < 3000 else None

    for b in blocks:
        try:
            data = _json.loads(b)
        except Exception:
            continue
        prod = find_product(data)
        if not prod:
            continue
        w = next((num(prod.get(k)) for k in ('width', 'Width') if num(prod.get(k)) is not None), None)
        d = next((num(prod.get(k)) for k in ('depth', 'Depth') if num(prod.get(k)) is not None), None)
        h = next((num(prod.get(k)) for k in ('height', 'Height') if num(prod.get(k)) is not None), None)
        if w is None and d is None and h is None:
            continue
        name = prod.get('name')
        color = prod.get('color')
        return {
            'ok': True,
            'name': name[:80] if isinstance(name, str) else None,
            'color': color if isinstance(color, str) else None,
            'w': w, 'd': d, 'h': h,
        }
    return None


def _to_cm(v, unit, ctx_mm):
    n = float(v)
    u = (unit or '').lower()
    cm = n / 10 if (u == 'mm' or (not u and ctx_mm)) else n * 100 if u == 'm' else n
    return round(cm, 1) if 0 < cm < 1000 else None


def text_dims(html):
    """본문(및 페이지 속 JSON 문자열)에서 가로×세로×높이 치수(cm) — api/_textdims.js와 같은 규칙."""
    t = re.sub(r'\\u([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), html)
    t = re.sub(r'<[^>]+>', ' ', t)
    t = t.replace('&nbsp;', ' ').replace('&#160;', ' ').replace('&times;', '×').replace('&#215;', '×')
    t = re.sub(r'\s+', ' ', t)
    N, U = r'(\d{1,4}(?:\.\d{1,2})?)', r'\s*(mm|cm|m)?'
    m = re.search(r'(?:W|가로|폭|너비)\s*[:：]?\s*' + N + U + r'[^\d]{0,12}?(?:D|세로|깊이)\s*[:：]?\s*' + N + U
                  + r'[^\d]{0,12}?(?:H|높이)\s*[:：]?\s*' + N + U, t, re.I)
    if m:
        g = m.groups()
        unit = g[5] or g[3] or g[1]
        big = any(float(x) > 300 for x in (g[0], g[2], g[4]))
        r = [_to_cm(g[0], g[1] or unit, big), _to_cm(g[2], g[3] or unit, big), _to_cm(g[4], g[5] or unit, big)]
        if all(r):
            return {'w': r[0], 'd': r[1], 'h': r[2], 'src': 'label'}
    m = re.search(r'(크기|사이즈|규격|치수|외경|제품\s*크기|size|dimension)[^\d]{0,30}?' + N + U + r'\s*[x×X*]\s*' + N + U
                  + r'\s*[x×X*]\s*' + N + U, t, re.I)
    if m:
        g = m.groups()[1:]
        unit = g[5] or g[3] or g[1]
        big = any(float(x) > 300 for x in (g[0], g[2], g[4]))
        r = [_to_cm(g[0], g[1] or unit, big), _to_cm(g[2], g[3] or unit, big), _to_cm(g[4], g[5] or unit, big)]
        if all(r):
            return {'w': r[0], 'd': r[1], 'h': r[2], 'src': 'size'}
    return None


def og_title(html):
    m = (re.search(r'<meta[^>]+property=["\']og:title["\'][^>]+content=["\']([^"\']+)', html, re.I)
         or re.search(r'<title>([^<]+)</title>', html, re.I))
    return m.group(1).replace('&amp;', '&').strip()[:80] if m else None


GLB_RE = re.compile(r'https://web-api\.ikea\.com/dimma/assets/[^"\'\s\\]+?\.glb(?:\?[^"\'\s\\]*)?')


def ikea_model(html, page_url):
    """이케아 제품이면 3D 모델(GLB) URL — api/fetch-dims.js와 같은 규칙. 실패하면 None."""
    host = urlparse(page_url).hostname or ''
    if not re.search(r'(^|\.)ikea\.com$', host, re.I):
        return None
    m = GLB_RE.search(html.replace('\\u002F', '/').replace('\\/', '/'))
    if m:
        return m.group(0)
    no = re.search(r'[sS]?(\d{8})/?$', urlparse(page_url).path)
    if not no:
        return None
    try:
        req = urllib.request.Request('https://www.ikea.com/global/assets/rotera/resources/%s.json' % no.group(1),
                                     headers={'User-Agent': UA})
        with urllib.request.urlopen(req, timeout=8, context=ssl.create_default_context()) as r:
            j = r.read(2 * 1024 * 1024).decode('utf-8', 'ignore').replace('\\/', '/')
        g = GLB_RE.search(j) or re.search(r'https:[^"\s]+?\.glb[^"\s]*', j)
        return g.group(0) if g else None
    except Exception:  # noqa: BLE001
        return None


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def do_GET(self):
        if self.path.startswith('/fetch-dims'):
            qs = parse_qs(urlparse(self.path).query)
            url = (qs.get('url') or [''])[0]
            if not safe_url(url):
                self.send_error(422, 'invalid or blocked url')
                return
            import json as _json
            try:
                req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': 'text/html,*/*'})
                ctx = ssl.create_default_context()
                with urllib.request.urlopen(req, timeout=12, context=ctx) as r:
                    data = r.read(3 * 1024 * 1024 + 1)
                if len(data) > 3 * 1024 * 1024:
                    raise ValueError('page too large')
                html = data.decode('utf-8', 'ignore')
                dims = extract_dims(html)
                if dims and None in (dims['w'], dims['d'], dims['h']):
                    t = text_dims(html)
                    if t:
                        dims.update({k: dims[k] if dims[k] is not None else t[k] for k in ('w', 'd', 'h')})
                model = ikea_model(html, url)
                if not dims:
                    t = text_dims(html)
                    if t:
                        dims = {'ok': True, 'name': og_title(html), 'w': t['w'], 'd': t['d'], 'h': t['h'], 'src': t['src']}
            except Exception as e:  # noqa: BLE001
                self.send_error(422, 'fetch failed: %s' % e)
                return
            if not dims:
                self.send_error(422, 'no dimensions found on this page')
                return
            if model:
                dims['model'] = model
            body = _json.dumps(dims).encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path.startswith('/fetch-model'):
            url = (parse_qs(urlparse(self.path).query).get('url') or [''])[0]
            pu = urlparse(url)
            if pu.scheme != 'https' or pu.hostname != 'web-api.ikea.com' or not pu.path.lower().endswith('.glb'):
                self.send_error(422, 'only ikea glb allowed')
                return
            try:
                req = urllib.request.Request(url, headers={'User-Agent': UA})
                with urllib.request.urlopen(req, timeout=20, context=ssl.create_default_context()) as r:
                    data = r.read(30 * 1024 * 1024 + 1)
                if len(data) > 30 * 1024 * 1024:
                    raise ValueError('model too large')
            except Exception as e:  # noqa: BLE001
                self.send_error(422, 'fetch failed: %s' % e)
                return
            self.send_response(200)
            self.send_header('Content-Type', 'model/gltf-binary')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if self.path.startswith('/fetch-image'):
            qs = parse_qs(urlparse(self.path).query)
            url = (qs.get('url') or [''])[0]
            if not safe_url(url):
                self.send_error(422, 'invalid or blocked url')
                return
            try:
                data, ctype = fetch(url)
            except Exception as e:  # noqa: BLE001
                self.send_error(422, 'fetch failed: %s' % e)
                return
            self.send_response(200)
            self.send_header('Content-Type', ctype or 'application/octet-stream')
            self.send_header('Content-Length', str(len(data)))
            self.send_header('Access-Control-Allow-Origin', '*')
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()

    def log_message(self, *a):  # 조용히
        pass


if __name__ == '__main__':
    with socketserver.ThreadingTCPServer(('0.0.0.0', PORT), Handler) as httpd:
        print('yuna room planner server: http://localhost:%d' % PORT)
        httpd.serve_forever()