#!/usr/bin/env bash
set -euo pipefail

config=${1:-deploy/nginx/nginx.conf}
python3 - "$config" <<'PY'
from pathlib import Path
import re
import sys


def fail(message):
    raise SystemExit(f'origin nginx contract: {message}')


def parse(text):
    # Keep quoted values atomic, including multiline directives and fake directives.
    lexer = re.compile(r'''\s+|\#[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[{};]|[^\s{};#"']+''', re.S)
    stack = [[]]
    words = []
    end = 0
    for match in lexer.finditer(text):
        token = match.group()
        if end != match.start():
            fail('malformed config token')
        end = match.end()
        if token.isspace() or token.startswith('#'):
            continue
        if token == '}':
            if len(stack) < 2 or words:
                fail('unexpected closing brace')
            stack.pop()
        elif token in (';', '{'):
            if not words:
                fail('empty directive')
            children = []
            stack[-1].append((words[0], tuple(words[1:]), children))
            if token == '{':
                stack.append(children)
            words.clear()
        else:
            words.append(token[1:-1] if token.startswith(('"', "'")) else token)
    if end != len(text) or len(stack) != 1 or words:
        fail('incomplete config')
    return stack[0]


def direct(nodes, name):
    return [n for n in nodes if n[0] == name]


def require(nodes, name, *args):
    matches = [n for n in direct(nodes, name) if n[1] == args]
    if len(matches) != 1:
        fail(f'expected one {name} {args}')
    return matches[0]


def each(nodes):
    for node in nodes:
        yield node
        yield from each(node[2])


def only(nodes, name, *args):
    node = require(nodes, name, *args)
    if len(direct(nodes, name)) != 1:
        fail(f'unexpected {name} override')
    return node


def locations(server, *expected):
    if sorted(node[1] for node in direct(list(each(server)), 'location')) != sorted(expected):
        fail('unexpected, nested or missing locations')


file = Path(sys.argv[1])
if not file.is_file():
    fail(f'file not found: {file}')
tree = parse(file.read_text())
servers = direct(tree, 'server')
if len(servers) != 6:
    fail('expected exactly six listener vhosts')


def server(name, *listen):
    matches = [server[2] for server in servers if ('listen', listen, []) in server[2]]
    if len(matches) != 1:
        fail(f'listener mismatch: {listen}')
    only(matches[0], 'server_name', *name)
    return matches[0]


origin = ('origin.jnu-oss-hub.com',)
internal = server(('jnu-oss-hub.com', 'localhost', '127.0.0.1', '[::1]'), '8081')
http = server(origin, '80')
tls = server(origin, '443', 'ssl')
for listener, ipv6 in ((('8081', 'default_server'), None), (('80', 'default_server'), ('[::]:80', 'default_server')), (('443', 'ssl', 'default_server'), ('[::]:443', 'ssl', 'default_server'))):
    default = server(('_',), *listener)
    only(default, 'return', '404')
    locations(default)
    if ipv6:
        require(default, 'listen', *ipv6)
    if listener[0] == '443':
        only(default, 'ssl_reject_handshake', 'on')
for nodes, port in ((http, ('[::]:80',)), (tls, ('[::]:443', 'ssl'))):
    require(nodes, 'listen', *port)
    if len(direct(nodes, 'listen')) != 2:
        fail('unexpected public listener')
only(internal, 'listen', '8081')

for _, _, vhost in servers:
    only(vhost, 'access_log', '/var/log/nginx/access.log', 'query_safe')
for _, args, _ in direct(tree, 'log_format'):
    if not ('$request_method $uri $server_protocol' in ' '.join(args)) or re.search(r'\$(?:request_uri|request\b|args\b|arg_|query_string|remote_user)', ' '.join(args)):
        fail('query or credentials in access log')
if {n[1][0] for n in direct(tree, 'log_format')} != {'query_safe', 'oauth_callback_safe'}:
    fail('missing safe log formats')

cert = '/etc/letsencrypt/live/origin.jnu-oss-hub.com/'
only(tls, 'ssl_certificate', cert + 'fullchain.pem')
only(tls, 'ssl_certificate_key', cert + 'privkey.pem')
only(tls, 'ssl_protocols', 'TLSv1.2', 'TLSv1.3')
only(tls, 'ssl_session_cache', 'shared:SSL:10m')
only(tls, 'ssl_session_timeout', '1d')
only(tls, 'ssl_session_tickets', 'off')
only(tls, 'auth_basic', 'OSS Hub origin')
only(tls, 'auth_basic_user_file', '/etc/nginx/oss-hub-origin.htpasswd')
require(tls, 'add_header', 'Strict-Transport-Security', 'max-age=31536000; includeSubDomains', 'always')

acme_path = ('^~', '/.well-known/acme-challenge/')
locations(http, acme_path, ('/',))
acme = require(http, 'location', *acme_path)[2]
only(acme, 'root', '/var/www/certbot')
only(acme, 'try_files', '$uri', '=404')
only(acme, 'auth_basic', 'off')
only(require(http, 'location', '/')[2], 'return', '308', 'https://origin.jnu-oss-hub.com$request_uri')
if direct(list(each(http)), 'proxy_pass'):
    fail('port 80 cannot proxy to the API')

webhook_path = ('=', '/hooks/jenkins')
webhook = require(tls, 'location', *webhook_path)[2]
only(only(webhook, 'limit_except', 'POST')[2], 'deny', 'all')
for name, args in (
    ('auth_basic', ('off',)),
    ('client_max_body_size', ('1m',)),
    ('limit_req', ('zone=oss_hub_webhook', 'burst=10', 'nodelay')),
    ('limit_req_status', ('429',)),
    ('error_log', ('/dev/null',)),
    ('proxy_pass', ('http://jenkins-bridge:18080/generic-webhook-trigger/invoke',)),
    ('proxy_set_header', ('Host', '$host')),
):
    only(webhook, name, *args)
if len(webhook) != 8:
    fail('unexpected webhook directive')
require(tree, 'limit_req_zone', '$binary_remote_addr', 'zone=oss_hub_webhook:1m', 'rate=5r/s')

rules = (
    (('=', '/api/v1/auth/github'), ('GET',), 'oauth', '5', '@origin_api'),
    (('=', '/api/v1/auth/github/callback'), ('GET',), 'oauth', '5', '@origin_oauth_callback'),
    (('=', '/api/v1/admin/collection/trigger'), ('POST',), 'admin_collection', '1', '@origin_api'),
    (('/api/v1/',), ('GET', 'HEAD', 'POST', 'PATCH', 'DELETE'), 'api', '30', '@origin_api_upload'),
)
paths = tuple(rule[0] for rule in rules)
locations(internal, *paths, ('/',))
locations(tls, *paths, ('/',), webhook_path, ('@origin_api',), ('@origin_api_upload',), ('@origin_oauth_callback',))
for vhost in (internal, tls):
    only(require(vhost, 'location', '/')[2], 'return', '404')
for zone, rate in (('api', '10r/s'), ('oauth', '10r/m'), ('admin_collection', '2r/m')):
    require(tree, 'limit_req_zone', '$vercel_client_key', f'zone={zone}:10m', f'rate={rate}')
only(require(tree, 'map', '$http_x_vercel_forwarded_for', '$vercel_client_key')[2], 'default', '$http_x_vercel_forwarded_for')

stripped = ('Authorization', 'X-Vercel-Forwarded-For', 'X-Origin-Rate-Key', 'X-RateLimit-Limit',
            'X-RateLimit-Remaining', 'X-RateLimit-Reset', 'X-Real-IP', 'X-Forwarded-For')


def headers(nodes, host, proto):
    for key, value in [*((key, '') for key in stripped), ('Host', host), ('X-Forwarded-Proto', proto)]:
        require(nodes, 'proxy_set_header', key, value)
        if len([node for node in direct(nodes, 'proxy_set_header') if node[1][0].lower() == key.lower()]) != 1:
            fail(f'override of protected header {key}')


def key_guard(nodes):
    only(only(nodes, 'if', '($vercel_client_key', '=', '', ')')[2], 'return', '403')
    only(nodes, 'proxy_pass', 'http://oss_hub_backend')


headers(tls, 'jnu-oss-hub.com', 'https')
for path, methods, zone, burst, dispatch in rules:
    local = require(internal, 'location', *path)[2]
    public = require(tls, 'location', *path)[2]
    for nodes in (local, public):
        only(only(nodes, 'limit_except', *methods)[2], 'deny', 'all')
        only(nodes, 'limit_req', f'zone={zone}', f'burst={burst}', 'nodelay')
        only(nodes, 'limit_req_status', '429')
        if path == ('/api/v1/',):
            only(nodes, 'client_max_body_size', '6m')
    key_guard(local)
    headers(local, '$host', '$client_scheme')
    only(public, 'try_files', '', dispatch)
    if direct(public, 'if') or direct(public, 'proxy_pass'):
        fail('TLS access must precede the missing-key check and proxying')

for dispatch in ('@origin_api', '@origin_api_upload', '@origin_oauth_callback'):
    named = require(tls, 'location', dispatch)[2]
    key_guard(named)
    # Chunked bodies are read in the named location, so only the generic API dispatch raises the limit.
    if dispatch == '@origin_api_upload':
        only(named, 'client_max_body_size', '6m')
    elif direct(named, 'client_max_body_size'):
        fail(f'{dispatch} must keep the default body limit')
    if direct(named, 'proxy_set_header'):
        fail('named proxy must inherit sanitized API headers')
    if dispatch == '@origin_oauth_callback':
        only(named, 'access_log', '/var/log/nginx/access.log', 'oauth_callback_safe')
        require(named, 'add_header', 'Referrer-Policy', 'no-referrer', 'always')
        require(named, 'add_header', 'Cache-Control', 'no-store', 'always')

for name, args, _ in each(tree):
    if (name in ('satisfy', 'include')
            or (name == 'server_name' and len(args) == 0)
            or (name == 'location' and any('/job/' in arg or 'discover-external' in arg for arg in args))):
        fail(f'forbidden access change: {name} {args}')
    if name == 'access_log' and args not in (('/var/log/nginx/access.log', 'query_safe'), ('/var/log/nginx/access.log', 'oauth_callback_safe')):
        fail('unexpected access log')
if len(direct(list(each(tls)), 'auth_basic')) != 2:
    fail('TLS basic auth exceptions must contain only the webhook')
print('origin nginx contract: ok')
PY
