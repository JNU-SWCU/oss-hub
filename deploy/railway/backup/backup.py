import hashlib
import json
import os
import re
import signal
import subprocess
from datetime import datetime, timezone
from urllib.parse import urlparse
from urllib.request import Request, urlopen

import boto3
from botocore.config import Config


LIMIT_SECONDS = 1200
PSQL = ['psql', '-XqAt', '-v', 'ON_ERROR_STOP=1']


# 백업과 대조 기준이 같은 시점을 보도록 스냅샷 하나를 공유한다.
def capture(pg):
    with subprocess.Popen(PSQL, env=pg, text=True, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as holder:
        try:
            holder.stdin.write('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SELECT pg_export_snapshot();\n')
            holder.stdin.flush()
            snapshot = holder.stdout.readline().strip()
            if not re.fullmatch(r'[0-9A-F-]+', snapshot):
                raise RuntimeError('Snapshot export failed')
            archive = subprocess.check_output(
                ['pg_dump', '-Fc', '--no-password', '--lock-wait-timeout=10s', f'--snapshot={snapshot}'], env=pg, timeout=300)
            manifest = subprocess.check_output(
                [*PSQL, '-v', f'snapshot={snapshot}', '-f', '/verify-snapshot.sql'], env=pg, timeout=300)
        except BaseException:
            # 응답 없는 psql을 기다리느라 실패 알림이 막히지 않게 한다.
            holder.kill()
            raise
    return archive, manifest


def railway_link(label):
    project, service, environment = (os.getenv(f'RAILWAY_{name}_ID', '') for name in ('PROJECT', 'SERVICE', 'ENVIRONMENT'))
    return f'<https://railway.com/project/{project}/service/{service}?environmentId={environment}|{label}>'


# 첫 줄은 알림 미리보기에도 보이므로 결과를 먼저 쓴다. 색 막대로 이상 여부를 구분한다.
def message(title, good, body, fields=(), footer=None):
    def text(value):
        return {'type': 'mrkdwn', 'text': value}
    blocks = [{'type': 'section', 'text': text(body)}]
    if fields:
        blocks.append({'type': 'section', 'fields': [text(f'*{name}*\n{value}') for name, value in fields]})
    if footer:
        blocks.append({'type': 'context', 'elements': [text(footer)]})
    return {'text': f'*{title}*', 'unfurl_links': False,
            'attachments': [{'color': '#079455' if good else '#D92D20', 'blocks': blocks}]}


# 이름이나 주소 없이 건수만 보낸다. 요약이 오지 않는 날은 백업부터 확인한다.
def summary(size, stats):
    problems = []
    if stats['mailFailed']:
        problems.append(f"발송에 실패했거나 결과를 모르는 메일이 *{stats['mailFailed']}건* 있습니다.")
    if stats['mailOldestMinutes'] >= 60:
        problems.append(f"메일이 *{stats['mailOldestMinutes']}분째* 대기 중입니다.")
    return message(
        f"OSS Hub 일일 요약: {'확인 필요' if problems else '이상 없음'}", not problems,
        '\n'.join(problems) or '백업을 저장했고 밀리거나 실패한 메일이 없습니다.',
        [('백업', f'{size / 1048576:.1f}MB 저장'), ('DB 크기', f"{stats['databaseMb']:,}MB"),
         ('메일 발송 (24시간)', f"{stats['mailSent']}건"), ('메일 대기', f"{stats['mailWaiting']}건")],
        f"{railway_link('백업 기록')} · <https://jnu-oss-hub.com|OSS Hub>")


def send(payload):
    body = json.dumps(payload).encode()
    with urlopen(Request(os.environ['SLACK_WEBHOOK_URL'], body, {'Content-Type': 'application/json'}), timeout=15):
        pass


# 백업은 이미 끝났으므로 요약 전송 실패로 작업을 실패시키지 않는다.
def report(pg, size):
    if not os.getenv('SLACK_WEBHOOK_URL'):
        return
    try:
        stats = json.loads(subprocess.check_output([*PSQL, '-f', '/summary.sql'], env=pg, timeout=60))
        send(summary(size, stats))
        print('SUMMARY=sent')
    except Exception as error:
        # 예외 문구에는 webhook 주소가 들어갈 수 있어 종류만 남긴다.
        print(f'SUMMARY=failed {type(error).__name__}')


def expire(*_):
    raise TimeoutError('Backup timed out')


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
    # 끝나지 않은 실행이 남으면 Railway가 다음 백업을 건너뛴다.
    signal.signal(signal.SIGALRM, expire)
    signal.alarm(LIMIT_SECONDS)
    try:
        backup()
    except Exception:
        # 알림을 보내지 못해도 원래 오류로 실패한다.
        try:
            send(message('OSS Hub 백업 실패', False,
                         f"오늘 백업이 저장되지 않았을 수 있습니다. {railway_link('백업 로그')}에서 원인을 확인하세요."))
        except Exception as error:
            print(f'ALERT=failed {type(error).__name__}')
        raise
