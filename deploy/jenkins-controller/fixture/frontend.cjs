const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const [certificate, failOnce, connect] = process.argv.slice(2);
const [hostname, port] = connect.split(':');
const domain = 'origin.jnu-oss-hub.com';
http
  .createServer((request, response) => {
    if (request.url === '/') {
      if (fs.existsSync(failOnce)) {
        fs.unlinkSync(failOnce);
        return response.writeHead(418).end('Injected candidate smoke failure');
      }
      return response.end('Fixture frontend');
    }
    const upstream = https.request(
      {
        hostname,
        port,
        servername: domain,
        ca: fs.readFileSync(certificate),
        path: request.url,
        method: request.method,
        headers: {
          ...request.headers,
          host: domain,
          authorization:
            'Basic ' + Buffer.from('fixture:fixture').toString('base64'),
          'x-vercel-forwarded-for': '192.0.2.2',
        },
      },
      (reply) => {
        response.writeHead(reply.statusCode, reply.headers);
        reply.pipe(response);
      },
    );
    upstream.on('error', () => response.writeHead(502).end());
    request.pipe(upstream);
  })
  .listen(18443, '127.0.0.1');
