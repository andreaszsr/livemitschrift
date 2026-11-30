"""Last-resort info page (Python stdlib only), used when nginx itself must stay off.

Every request gets the same static 503 page; no request data is interpreted.
"""
import http.server
import os
import socket
import ssl

CREDENTIALS = os.environ['CREDENTIALS_DIRECTORY']
with open(f'{CREDENTIALS}/info.html', 'rb') as handle:
    PAGE = handle.read()
TLS = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
TLS.minimum_version = ssl.TLSVersion.TLSv1_2
TLS.load_cert_chain(f'{CREDENTIALS}/cert.pem', f'{CREDENTIALS}/key.pem')


class Handler(http.server.BaseHTTPRequestHandler):
    timeout = 5  # also bounds the TLS handshake, which runs in the worker thread
    server_version, sys_version = 'info', ''

    def answer(self):
        self.send_response(503)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(PAGE)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Retry-After', '300')
        self.send_header('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'")
        self.end_headers()
        if self.command != 'HEAD':
            self.wfile.write(PAGE)

    do_GET = do_HEAD = do_POST = do_DELETE = do_OPTIONS = do_PUT = answer

    def log_message(self, *args):
        pass  # request lines contain notebook capabilities


class Server(http.server.ThreadingHTTPServer):
    # Dual stack where the kernel has IPv6.
    address_family = socket.AF_INET6 if os.path.exists('/proc/net/if_inet6') else socket.AF_INET

    def server_bind(self):
        if self.address_family == socket.AF_INET6:
            self.socket.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
        super().server_bind()

    def get_request(self):
        connection, address = super().get_request()
        return TLS.wrap_socket(connection, server_side=True, do_handshake_on_connect=False), address

    def handle_error(self, request, client_address):
        pass


Server(('', 443), Handler).serve_forever()
