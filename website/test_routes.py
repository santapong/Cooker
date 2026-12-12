"""Exercise the exported site without a Vercel account or a running Cooker."""
from http.client import HTTPConnection
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

import export_public
import preview


class PublicRoutes(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.output = Path(tmp.name) / 'public-dist'
        with patch.object(export_public, 'OUTPUT', cls.output):
            export_public.main()
        cls.httpd = preview.server(0, cls.output)
        cls.addClassCleanup(cls.httpd.server_close)
        thread = Thread(target=cls.httpd.serve_forever, daemon=True)
        thread.start()
        cls.addClassCleanup(thread.join)
        cls.addClassCleanup(cls.httpd.shutdown)

    def get(self, path):
        client = HTTPConnection(*self.httpd.server_address, timeout=3)
        try:
            client.request('GET', path)
            response = client.getresponse()
            return response.status, response.headers, response.read()
        finally:
            client.close()

    def test_public_pages_and_policy(self):
        config = json.loads((self.output / 'vercel.json').read_bytes())
        self.assertIs(config['cleanUrls'], True)
        self.assertIs(config['trailingSlash'], False)
        self.assertEqual({f.name for f in self.output.rglob('*.html')},
                         {'index.html', 'docs.html', 'workspace.html'})
        for route, file in [('/', 'index'), ('/docs', 'docs'), ('/workspace', 'workspace')]:
            with self.subTest(route=route):
                status, headers, body = self.get(route + '?source=docs')
                self.assertEqual(status, 200)
                self.assertEqual(headers.get_content_type(), 'text/html')
                self.assertIn("script-src 'self'", headers['Content-Security-Policy'])
                self.assertEqual(body, (self.output / (file + '.html')).read_bytes())

    def test_direct_links_and_dag_bookmarks(self):
        for name in ['index.html', 'docs.html', 'workspace.html', 'kitchen-page.js',
                     'workspace.js', 'workspace-dag.js']:
            self.assertNotRegex((self.output / name).read_text(),
                                r'(?:index|docs|workspace)\.html', name)
        home = (self.output / 'index.html').read_text()
        for url in ['/docs#quickstart', '/workspace#pipeline/storefront', '/workspace#pipeline/n8n']:
            self.assertIn(f'href="{url}"', home)
        self.assertIn('name="robots" content="noindex"', (self.output / 'workspace.html').read_text())

    def test_old_bookmarks_retain_query(self):
        query = '?ref=qa%2Fdag&lang=en'
        for old, new in [('/index.html', '/'), ('/docs.html', '/docs'), ('/docs/', '/docs'),
                         ('/workspace.html', '/workspace'), ('/workspace/', '/workspace')]:
            with self.subTest(old=old):
                status, headers, _ = self.get(old + query)
                self.assertEqual(status, 308)
                self.assertEqual(headers['Location'], new + query)

    def test_assets_and_unknown_routes(self):
        status, headers, body = self.get('/docs.css?v=check')
        self.assertEqual((status, headers.get_content_type()), (200, 'text/css'))
        self.assertEqual(body, (self.output / 'docs.css').read_bytes())
        for path in ['/login', '/login.html', '/signin', '/api/v1', '/workspace/other', '/preview.py']:
            with self.subTest(path=path):
                self.assertEqual(self.get(path)[0], 404)
