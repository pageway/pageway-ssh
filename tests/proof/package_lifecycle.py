import argparse
import grp
import hashlib
import json
import os
from pathlib import Path
import pwd
import subprocess

ROOT = Path('/tmp/pageway-ssh-product-20261130')
SNAPSHOT = ROOT / 'package-lifecycle.json'
STATE = Path('/var/lib/pageway-ssh')
ENVIRONMENT = Path('/etc/pageway-ssh/environment')
ENDPOINT = Path('/run/pageway-ssh-endpoint.json')


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def property_value(unit, name):
    return output('systemctl', 'show', unit, '--property', name, '--value')


def inventory():
    files = [ENVIRONMENT, STATE, *sorted(STATE.rglob('*'))]
    result = {}
    for path in files:
        assert not path.is_symlink(), path
        stat = path.stat()
        result[str(path)] = {
            'mode': stat.st_mode & 0o777,
            'uid': stat.st_uid,
            'gid': stat.st_gid,
            'sha256': hashlib.sha256(path.read_bytes()).hexdigest() if path.is_file() else None,
        }
    return result


def native_ssh():
    assert property_value('ssh.service', 'MainPID') == '643'
    assert property_value('ssh.service', 'ActiveState') == 'active'
    assert property_value('ssh.service', 'UnitFileState') == 'enabled'
    config = output('/usr/sbin/sshd', '-T')
    assert 'permitrootlogin without-password\n' in config
    return hashlib.sha256(config.encode()).hexdigest()


def identity():
    account = pwd.getpwnam('pageway-ssh')
    assert 100 <= account.pw_uid <= 999
    assert account.pw_dir == str(STATE)
    assert account.pw_shell == '/usr/sbin/nologin'
    assert account.pw_gecos.rstrip(',') == 'Pageway SSH service'
    return {'uid': account.pw_uid, 'gid': account.pw_gid}


def service():
    assert property_value('pageway-ssh.service', 'ActiveState') == 'active'
    assert property_value('pageway-ssh.service', 'UnitFileState') == 'enabled'
    assert property_value('pageway-ssh.service', 'User') == 'pageway-ssh'
    pid = int(property_value('pageway-ssh.service', 'MainPID'))
    assert os.readlink(f'/proc/{pid}/exe') == '/usr/bin/pageway-ssh'
    uid_line = next(line for line in Path(f'/proc/{pid}/status').read_text().splitlines() if line.startswith('Uid:'))
    assert all(int(value) == identity()['uid'] for value in uid_line.split()[1:])
    endpoint = json.loads(ENDPOINT.read_text())
    assert endpoint['host'] in ('127.0.0.1', '::1') and endpoint['port'] == 22
    return pid


def main(mode):
    assert os.geteuid() == 0
    if mode == 'snapshot':
        assert not SNAPSHOT.exists()
        current = {'pid': service(), 'identity': identity(), 'files': inventory(), 'ssh': native_ssh()}
        assert current['files'][str(STATE)]['mode'] == 0o700
        for name, metadata in current['files'].items():
            if name.startswith(str(STATE)):
                assert metadata['uid'] == current['identity']['uid']
                assert metadata['gid'] == current['identity']['gid']
                assert metadata['mode'] == (0o600 if metadata['sha256'] else 0o700)
        with SNAPSHOT.open('x') as stream:
            json.dump(current, stream)
        SNAPSHOT.chmod(0o600)
        print('Verified: installed service is unprivileged, endpoint is detected, private data is restricted.')
        return
    previous = json.loads(SNAPSHOT.read_text())
    assert previous['identity'] == identity()
    assert previous['files'] == inventory()
    assert previous['ssh'] == native_ssh()
    if mode == 'upgraded':
        assert service() != previous['pid']
        print('Verified: only Pageway restarted; environment, CA, identity and native SSH are unchanged.')
    elif mode in ('removed', 'cleanup'):
        assert not Path('/usr/bin/pageway-ssh').exists()
        assert not ENDPOINT.exists()
        assert property_value('pageway-ssh.service', 'ActiveState') == 'inactive'
        print('Verified: removal stopped Pageway and preserved environment, CA, account and native SSH.')
        if mode == 'cleanup':
            import shutil
            group = grp.getgrnam('pageway-ssh')
            assert group.gr_gid == previous['identity']['gid'] and not group.gr_mem
            assert all(account.pw_name == 'pageway-ssh' for account in pwd.getpwall() if account.pw_gid == group.gr_gid)
            assert not ENVIRONMENT.parent.is_symlink()
            assert set(ENVIRONMENT.parent.iterdir()) == {ENVIRONMENT}
            subprocess.run(['userdel', 'pageway-ssh'], check=True)
            try:
                grp.getgrnam('pageway-ssh')
            except KeyError:
                pass
            else:
                subprocess.run(['groupdel', 'pageway-ssh'], check=True)
            shutil.rmtree(STATE)
            shutil.rmtree(ENVIRONMENT.parent)
            print('Removed only this test installation identity, environment and certificate data.')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('mode', choices=('snapshot', 'upgraded', 'removed', 'cleanup'))
    main(parser.parse_args().mode)
