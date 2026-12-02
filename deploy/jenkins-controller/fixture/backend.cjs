const http = require('node:http');
const fs = require('node:fs');

for (const role of ['collection', 'operations']) {
  const key = `/run/secrets/github_${role}_app_private_key`;
  if (
    process.getuid() !== 1000 ||
    fs.statSync(key).gid !== 1000 ||
    !fs.readFileSync(key).length
  ) {
    throw new Error(
      `Invalid key metadata: ${role} uid=${process.getuid()} gid=${fs.statSync(key).gid}`,
    );
  }
}
http
  .createServer((request, response) => {
    request.resume();
    request.on('end', () => {
      if (request.url === '/api/v1/health') response.end('ok');
      else
        response
          .writeHead(
            request.method === 'POST' || request.url.endsWith('/1') ? 401 : 404,
          )
          .end();
    });
  })
  .listen(4000, '0.0.0.0');
