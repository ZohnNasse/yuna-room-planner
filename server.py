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


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def do_GET(self):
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