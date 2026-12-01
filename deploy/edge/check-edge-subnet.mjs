import { execFileSync } from 'node:child_process';

const run = (file, args) => execFileSync(file, args, { encoding: 'utf8' });
const target = '172.30.254.0/29';

function range(cidr) {
  const [ip, prefix = '32'] = cidr.split('/');
  const octets = ip.split('.');
  if (
    octets.length !== 4 ||
    octets.some((n) => !/^\d{1,3}$/.test(n) || Number(n) > 255) ||
    !/^\d{1,2}$/.test(prefix) ||
    Number(prefix) > 32
  ) {
    throw new Error(`invalid IPv4 prefix: ${cidr}`);
  }
  const address = octets.reduce((acc, octet) => acc * 256 + Number(octet), 0);
  const size = 2 ** (32 - Number(prefix));
  const start = Math.floor(address / size) * size;
  return [start, start + size - 1];
}

try {
  const ids = run('docker', ['network', 'ls', '-q'])
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!ids.length) throw new Error('missing Docker network inventory');
  const networks = JSON.parse(run('docker', ['network', 'inspect', ...ids]));
  if (networks.some((network) => network.Name === 'oss-hub-edge'))
    throw new Error('edge network already exists');
  const prefixes = networks.flatMap((network) =>
    (network.IPAM?.Config ?? []).flatMap(({ Subnet }) =>
      Subnet && !Subnet.includes(':') ? [Subnet] : [],
    ),
  );
  for (const { dst } of JSON.parse(
    run('ip', ['-j', '-4', 'route', 'show', 'table', 'all']),
  )) {
    if (dst && dst !== 'default') prefixes.push(dst);
  }
  const [start, end] = range(target);
  for (const prefix of prefixes) {
    const [low, high] = range(prefix);
    if (low <= end && start <= high)
      throw new Error(`${target} overlaps ${prefix}`);
  }
} catch (error) {
  console.error(`FAIL_CLOSED EDGE_SUBNET_CHECK: ${error.message}`);
  process.exitCode = 1;
}
