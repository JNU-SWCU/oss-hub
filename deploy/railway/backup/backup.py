import hashlib
import json
import os
import re
import subprocess
from datetime import datetime, timezone
from urllib.parse import urlparse

import boto3
from botocore.config import Config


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
    archive = subprocess.check_output(['pg_dump', '-Fc', '--no-password', '--lock-wait-timeout=10s'], env=pg, timeout=300)
    toc = subprocess.check_output(['pg_restore', '--list'], input=archive).splitlines()
    tables = sum(b' TABLE DATA ' in row for row in toc)
    views = sum(b' MATERIALIZED VIEW DATA ' in row for row in toc)
    if tables < 39 or views < 4:
        raise RuntimeError('Incomplete archive')
    payload = subprocess.check_output(['age', '-r', config['recipient']], input=archive)
    digest = hashlib.sha256(payload).hexdigest()
    now = datetime.now(timezone.utc)
    key = f'database-backups/{db}/{now:%Y/%m/%d/%H%M%S}-{digest[:12]}.dump.age'
    client = boto3.client('s3', endpoint_url=config['endpoint'], region_name='auto',
                          aws_access_key_id=config['access'], aws_secret_access_key=config['secret'],
                          config=Config(request_checksum_calculation='when_required', s3={'addressing_style': 'path'}))
    target = dict(Bucket='oss-hub', Key=key)
    client.put_object(**target, Body=payload, IfNoneMatch='*', Metadata={'sha256': digest})
    obj = client.get_object(**target)
    if hashlib.sha256(obj['Body'].read()).hexdigest() != digest:
        raise RuntimeError('Remote checksum mismatch')
    print(json.dumps(dict(key=key, sha256=digest, tables=tables, views=views)))


if __name__ == '__main__':
    if os.getenv('BACKUP_CONFIG'):
        backup()
    else:
        raise SystemExit('Missing BACKUP_CONFIG')
