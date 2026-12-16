import http.server, os, time
here = os.path.dirname(os.path.abspath(__file__))
class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k): super().__init__(*a, directory=here, **k)
    def log_message(self, *a): pass
    def do_POST(self):
        body = self.rfile.read(int(self.headers['Content-Length']))
        name = 'mapping.json' if self.path == '/save' else 'log-%d.json' % time.time()
        p = os.path.join(here, name)
        open(p, 'wb').write(body)
        if self.path != '/save': print('saved', p, len(body), flush=True)
        self.send_response(200); self.end_headers()
http.server.ThreadingHTTPServer(('127.0.0.1', 8765), H).serve_forever()
