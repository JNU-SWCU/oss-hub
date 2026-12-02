const net = require('node:net');
const [ip, port, targetPort] = process.argv.slice(2);
net
  .createServer((incoming) => {
    const target = net.connect(Number(targetPort), '127.0.0.1');
    incoming.on('error', () => target.destroy());
    target.on('error', () => incoming.destroy());
    incoming.pipe(target).pipe(incoming);
  })
  .listen(Number(port), ip);
