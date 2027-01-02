import hashlib
import json
import os
import re
import subprocess
from datetime import datetime, timezone
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import boto3
from botocore.config import Config


PSQL = ['psql', '-XqAt', '-v', 'ON_ERROR_STOP=1']


# 백업과 대조 기준이 같은 시점을 보도록 스냅샷 하나를 공유한다.
def capture(pg):
    with subprocess.Popen(PSQL, env=pg, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as holder:
        holder.stdin.write('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();\n')
        holder.stdin.flush()
        snapshot = holder.stdout.readline().strip()
        if not re.fullmatch(r'[0-9A-F-]+', snapshot):
            raise RuntimeError('Snapshot export failed')
        archive = subprocess.check_output(
            ['pg_dump', '-Fc', '--no-password', '--lock-wait-timeout=10s', f'--snapshot={snapshot}'], env=pg, timeout=300)
        manifest = subprocess.check_output(
            [*PSQL, '-v', f'snapshot={snapshot}', '-f', '/verify-snapshot.sql'], env=pg, timeout=300)
    return archive, manifest


# 이름이나 주소 없이 건수만 보낸다. 요약이 오지 않는 날은 백업부터 확인한다.
def summary_text(size, stats):
    problems = []
    if stats['mailFailed']:
        problems.append(f"발송 실패·미확인 메일 {stats['mailFailed']}건")
    if stats['mailOldestMinutes'] >= 60:
        problems.append(f"메일이 {stats['mailOldestMinutes']}분째 대기 중")
    return '\n'.join([
        f"OSS Hub 일일 요약: {', '.join(problems) if problems else '이상 없음'}",
        f"- 백업: 성공, {size / 1048576:.1f}MB",
        f"- DB: {stats['databaseMb']}MB",
        f"- 메일: 24시간 발송 {stats['mailSent']}건, 대기 {stats['mailWaiting']}건",
    ])


def send(text):
    body = json.dumps({'text': text}).encode()
    with urlopen(Request(os.environ['SLACK_WEBHOOK_URL'], body, {'Content-Type': 'application/json'}), timeout=15):
        pass


# 백업은 이미 끝났으므로 요약 전송 실패로 작업을 실패시키지 않는다.
def report(pg, size):
    if not os.getenv('SLACK_WEBHOOK_URL'):
        return
    try:
        stats = json.loads(subprocess.check_output([*PSQL, '-f', '/summary.sql'], env=pg, timeout=60))
        send(summary_text(size, stats))
        print('SUMMARY=sent')
    except Exception as error:
        # 예외 문구에는 webhook 주소가 들어갈 수 있어 종류만 남긴다.
        print(f'SUMMARY=failed {type(error).__name__}')


def backup():
    env = os.environ
    if env.get('RAILWAY_REPLICA_REGION') != 'asia-southeast1-eqsg3a':
        raise RuntimeError('Unexpected backup region')
    config = json.loads(env['BACKUP_CONFIG'])
    endpoint = urlparse(config['endpoint'])
    if endpoint.scheme != 'https' or not re.fullmatch(r'[a-f0-9]{32}\.r2\.cloudflarestorage\.com', endpoint.hostname or ''):
        raise RuntimeError('Invalid R2 endpoint')
    db = config['database']
    if not re.fullmatch(r'oss_hub_[0-9]{6}', db):
        raise RuntimeError('Unexpected database')
    pg = dict(PATH=env['PATH'], PGUSER='sg_backup', PGDATABASE=db,
              PGHOST=env['DATABASE_HOST'], PGCONNECT_TIMEOUT='10',
              PGPASSWORD=config['password'])
    archive, manifest = capture(pg)
    toc = subprocess.check_output(['pg_restore', '--list'], input=archive).splitlines()
    tables = sum(b' TABLE DATA ' in row for row in toc)
    views = sum(b' MATERIALIZED VIEW DATA ' in row for row in toc)
    if tables < 39 or views < 4:
        raise RuntimeError('Incomplete archive')
    encrypted = [subprocess.check_output(['age', '-r', config['recipient']], input=data) for data in (archive, manifest)]
    digest = hashlib.sha256(encrypted[0]).hexdigest()
    now = datetime.now(timezone.utc)
    key = f'database-backups/{db}/{now:%Y/%m/%d/%H%M%S}-{digest[:12]}'
    client = boto3.client('s3', endpoint_url=config['endpoint'], region_name='auto',
                          aws_access_key_id=config['access'], aws_secret_access_key=config['secret'],
                          config=Config(request_checksum_calculation='when_required', s3={'addressing_style': 'path'}))
    # 대조 기준을 먼저 올려 .dump.age가 있으면 항상 짝이 있게 한다.
    for suffix, payload in (('manifest', encrypted[1]), ('dump', encrypted[0])):
        target = dict(Bucket='oss-hub', Key=f'{key}.{suffix}.age')
        sha256 = hashlib.sha256(payload).hexdigest()
        client.put_object(**target, Body=payload, IfNoneMatch='*', Metadata={'sha256': sha256})
        obj = client.get_object(**target)
        if hashlib.sha256(obj['Body'].read()).hexdigest() != sha256:
            raise RuntimeError('Remote checksum mismatch')
    print(json.dumps(dict(key=f'{key}.dump.age', sha256=digest, tables=tables, views=views)))
    report(pg, len(encrypted[0]))


if __name__ == '__main__':
    try:
        backup()
    except Exception:
        # 알림을 보내지 못해도 원래 오류로 실패한다.
        try:
            send('OSS Hub 백업 실패: 오늘 백업이 저장되지 않았을 수 있습니다. Railway의 r2-backup 로그를 확인하세요.')
        except Exception as error:
            print(f'ALERT=failed {type(error).__name__}')
        raise
