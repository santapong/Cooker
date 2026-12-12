"""Preview Cooker's static export on loopback with its clean page URLs."""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
from urllib.parse import urlsplit

from build import OUTPUT as REVIEW
from export_public import OUTPUT


class Preview(SimpleHTTPRequestHandler):
    pages = {'/': '/index.html', '/docs': '/docs.html', '/workspace': '/workspace.html'}
    redirects = {file: route for route, file in pages.items()}
    redirects.update({route + '/': route for route in pages if route != '/'})

    def send_head(self):
        url = urlsplit(self.path)
        if url.path in self.redirects:
            target = self.redirects[url.path]
            self.send_response(308)
            self.send_header('Location', target + ('?' + url.query if url.query else ''))
            self.send_header('Content-Length', '0')
            self.end_headers()
            return None
        self.path = self.pages.get(url.path, url.path)
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)

    def end_headers(self):
        for header in self.server.site_headers:
            self.send_header(header['key'], header['value'])
        super().end_headers()


def server(port=4637, directory=OUTPUT):
    if not (directory / 'vercel.json').is_file():
        raise SystemExit('Build the website first with python3 website/export_public.py')
    config = json.loads((directory / 'vercel.json').read_text())
    httpd = ThreadingHTTPServer(('127.0.0.1', port), partial(Preview, directory=directory))
    httpd.site_headers = [header for rule in config['headers'] if rule['source'] == '/(.*)'
                          for header in rule['headers']]
    return httpd


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--review', action='store_true', help='Serve the local design-review build')
    args = parser.parse_args()
    with server(directory=REVIEW if args.review else OUTPUT) as httpd:
        print('Cooker website preview at http://127.0.0.1:4637/', flush=True)
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
