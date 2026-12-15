#!/bin/bash
set -euo pipefail
cd /opt/beacon-next
test -f /etc/beacon-next.env
test -s incoming/site.tgz
test -s incoming/EgoLiteSetup.exe
test -s incoming/HermesBundled.msixbundle
if ! id beacon-next >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /var/lib/beacon-next --shell /usr/sbin/nologin beacon-next
fi
chmod 755 /opt/beacon-next
chmod 700 incoming
umask 022
dir="releases/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$dir"
tar --no-same-owner -xzf incoming/site.tgz -C "$dir"
cd "$dir"
mkdir -p release/downloads
for f in ../../incoming/Beacon-*.exe ../../incoming/Beacon-*.zip ../../incoming/EgoLiteSetup.exe ../../incoming/HermesBundled.msixbundle; do
    ln "$f" release/downloads/
done
chmod 644 release/downloads/*
python3 - <<'PY'
import os,json,hashlib
path='release/downloads.json'
items=json.load(open(path))
for name,filename,version,platform in [
    ('Ego Browser · ego lite','EgoLiteSetup.exe','官方安装器','Windows x64'),
    ('Hermes Agent','HermesBundled.msixbundle','1.0.4','Windows x64 / ARM64')]:
    items.append(dict(name=name,url='/downloads/'+filename,version=version,platform=platform))
for item in items:
    file='release'+item['url']
    h=hashlib.sha256()
    with open(file,'rb') as stream:
        for block in iter(lambda:stream.read(4*1024*1024),b''): h.update(block)
    assert not item.get('sha256') or h.hexdigest()==item['sha256']
    item.update(sha256=h.hexdigest(),size=os.path.getsize(file))
with open(path,'w') as out:json.dump(items,out,ensure_ascii=False)
PY
install -m 644 deploy/beacon-next.service /etc/systemd/system/beacon-next.service
install -m 644 deploy/nginx.conf /etc/nginx/conf.d/beacon-next.conf
cd /opt/beacon-next
ln -sfn "$dir" next
mv -Tf next current
systemctl daemon-reload
systemctl enable beacon-next
systemctl restart beacon-next
for i in {1..12}; do
  if curl -sf http://127.0.0.1:9601/api/health; then break; fi
  sleep 1
done
curl -fsS http://127.0.0.1:9601/api/health
nginx -t
systemctl reload nginx
curl -fsS --retry 4 --retry-all-errors --retry-delay 1 --resolve test.fpigeon.fun:443:127.0.0.1 https://test.fpigeon.fun/api/downloads
