// GitHub OAuth, Google 토큰, Gmail SMTP를 대신한다. 메일은 밖으로 나가지 않고 메모리에만 남는다.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const tls = require('node:tls');

const options = {
  key: fs.readFileSync('/certs/key.pem'),
  cert: fs.readFileSync('/certs/cert.pem'),
};
const mails = [];

function reply(req, body) {
  const number = Number((req.headers.authorization ?? '').split('tok-')[1]);
  switch (req.url) {
    case '/login/oauth/access_token':
      return { access_token: `tok-${JSON.parse(body).code}` };
    case '/user':
      return { id: number, login: `synthetic-${number}`, name: '합성' };
    case '/user/emails':
      return [
        {
          email: `user-${number}@example.test`,
          primary: true,
          verified: true,
        },
      ];
    case '/o/oauth2/token':
      return { access_token: 'synthetic', expires_in: 3600 };
    default:
      return null;
  }
}

https
  .createServer(options, (req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const value = reply(req, body);
      res.writeHead(value ? 200 : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(value ?? { message: 'synthetic' }));
    });
  })
  .listen(443);

tls
  .createServer(options, (socket) => {
    let receiving = false;
    let buffer = '';
    socket.on('error', () => {});
    socket.write('220 synthetic ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      for (;;) {
        const mark = receiving ? '\r\n.\r\n' : '\r\n';
        const end = buffer.indexOf(mark);
        if (end < 0) return;
        const text = buffer.slice(0, end);
        buffer = buffer.slice(end + mark.length);
        if (receiving) {
          mails.push(text);
          receiving = false;
          socket.write('250 stored\r\n');
        } else if (/^EHLO/i.test(text)) {
          socket.write('250-synthetic\r\n250 AUTH XOAUTH2\r\n');
        } else if (/^AUTH/i.test(text)) {
          socket.write('235 ok\r\n');
        } else if (/^DATA/i.test(text)) {
          receiving = true;
          socket.write('354 go\r\n');
        } else if (/^QUIT/i.test(text)) {
          socket.end('221 bye\r\n');
        } else {
          socket.write('250 ok\r\n');
        }
      }
    });
  })
  .listen(465);

http.createServer((_req, res) => res.end(JSON.stringify(mails))).listen(8025);
