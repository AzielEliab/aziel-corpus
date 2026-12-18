"""ARCH-001 / AUD-105: launcher port choice uses bind verification, not connect_ex."""
import importlib.util
import socket
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('aziel_launcher_aud105', ROOT / 'aziel_launcher.py')
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)


class _Plain(BaseHTTPRequestHandler):
    def do_GET(self):
        b = b'not aziel'
        self.send_response(200)
        self.send_header('Content-Length', str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def log_message(self, *a):
        pass


def _free_base():
    for _ in range(50):
        s = socket.socket()
        s.bind(('127.0.0.1', 0))
        base = s.getsockname()[1]
        s.close()
        if base > 65000:
            continue
        held, ok = [], True
        try:
            for p in range(base, base + 3):
                t = socket.socket()
                t.bind(('127.0.0.1', p))
                held.append(t)
        except OSError:
            ok = False
        finally:
            for t in held:
                t.close()
        if ok:
            return base
    raise unittest.SkipTest('no free port block')


class Aud105BindTest(unittest.TestCase):
    def test_default_port_reported_free_when_free(self):
        base = _free_base()
        self.assertFalse(launcher.port_open('127.0.0.1', base))
        picked, existing = launcher.choose_port('127.0.0.1', base)
        self.assertEqual(picked, base)
        self.assertFalse(existing)

    def test_bound_but_not_listening_socket_counts_as_occupied(self):
        # A socket that is bound without listen() refuses connect_ex probes on some
        # stacks only slowly; bind verification sees it immediately.
        base = _free_base()
        held = socket.socket()
        held.bind(('127.0.0.1', base))
        try:
            self.assertTrue(launcher.port_open('127.0.0.1', base))
            picked, existing = launcher.choose_port('127.0.0.1', base)
            self.assertGreater(picked, base)
            self.assertFalse(existing)
        finally:
            held.close()

    def test_listening_foreign_service_falls_forward(self):
        base = _free_base()
        srv = ThreadingHTTPServer(('127.0.0.1', base), _Plain)
        t = threading.Thread(target=srv.serve_forever, daemon=True)
        t.start()
        try:
            picked, existing = launcher.choose_port('127.0.0.1', base)
            self.assertEqual(picked, base + 1)
            self.assertFalse(existing)
        finally:
            srv.shutdown()
            srv.server_close()
            t.join(timeout=2)

    def test_probe_does_not_use_connect_ex_when_bind_answers(self):
        base = _free_base()
        calls = []
        real = socket.socket.connect_ex

        def spy(self, addr):
            calls.append(addr)
            return real(self, addr)

        socket.socket.connect_ex = spy
        try:
            launcher.port_open('127.0.0.1', base)
        finally:
            socket.socket.connect_ex = real
        self.assertEqual(calls, [])


if __name__ == '__main__':
    unittest.main()
