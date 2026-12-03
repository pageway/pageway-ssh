import argparse
import os
from pathlib import Path
import pwd
import shutil
import signal
import socket
import subprocess

ROOT = Path('/tmp/pageway-ssh-product-20261130')
RUN = Path('/run/pageway-ssh-product-20261130')
RUNTIME = Path('/usr/local/lib/pageway-ssh-product-20261130')
DATA = Path('/var/lib/pageway-ssh-product-20261130')
UNIT = Path('/run/systemd/system/pageway-ssh-product-20261130.service')
USER = 'pwysshproduct20261130'
OWNER = 'pageway-product-proof-20261130-045c215d'
ENDPOINT = Path('/run/pageway-ssh-endpoint.json')


def command(*args):
    subprocess.run(args, check=True)


def verify_owner():
    if (RUN / '.owner').read_text() != OWNER or pwd.getpwnam(USER).pw_gecos != OWNER:
        raise RuntimeError('Test resource ownership does not match.')


def stop_sshd():
    pid_file = RUN / 'sshd.pid'
    if not pid_file.exists():
        with socket.socket() as check:
            check.bind(('127.0.0.1', 22273))
        return
    pid = int(pid_file.read_text())
    process = Path('/proc') / str(pid)
    if process.exists():
        command_line = (process / 'cmdline').read_bytes().replace(b'\0', b' ')
        if os.readlink(process / 'exe') != '/usr/sbin/sshd' or b' -f ' + str(RUN / 'sshd.conf').encode() + b' ' not in command_line:
            raise RuntimeError('The recorded process is not this test sshd.')
        os.kill(pid, signal.SIGTERM)


def start_sshd():
    command('/usr/sbin/sshd', '-t', '-f', str(RUN / 'sshd.conf'))
    command('/usr/sbin/sshd', '-f', str(RUN / 'sshd.conf'), '-E', str(RUN / 'sshd.log'))


def rotate():
    verify_owner()
    stop_sshd()
    key = RUN / 'host_ed25519'
    key.unlink()
    key.with_suffix('.pub').unlink()
    command('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(key))
    start_sshd()
    command('ssh-keygen', '-lf', str(key.with_suffix('.pub')))


def cleanup():
    verify_owner()
    command('systemctl', 'stop', UNIT.name)
    stop_sshd()
    UNIT.unlink()
    command('systemctl', 'daemon-reload')
    ENDPOINT.unlink(missing_ok=True)
    command('userdel', '--remove', USER)
    for path in [RUN, RUNTIME, DATA, ROOT]:
        if path.exists():
            shutil.rmtree(path)


def setup():
    if any(path.exists() or path.is_symlink() for path in [RUN, RUNTIME, DATA, UNIT, ENDPOINT]):
        raise RuntimeError('Existing resources will not be overwritten.')
    try:
        pwd.getpwnam(USER)
    except KeyError:
        pass
    else:
        raise RuntimeError('Existing account will not be reused.')
    for host, port in [('127.0.0.1', 22273), ('0.0.0.0', 7173)]:
        with socket.socket() as check:
            check.bind((host, port))
    RUN.mkdir(mode=0o700)
    (RUN / '.owner').write_text(OWNER)
    command('useradd', '--create-home', '--shell', '/bin/bash', '--comment', OWNER, USER)
    subprocess.run(['chpasswd'], input=f'{USER}:pageway-proof-only-20261130\n', text=True, check=True)
    account = pwd.getpwnam(USER)
    keys = Path(account.pw_dir) / '.ssh'
    keys.mkdir(mode=0o700)
    authorized = keys / 'authorized_keys'
    authorized.write_text(''.join((ROOT / name).read_text() for name in ['product_ed25519.pub', 'product_encrypted.pub', 'product_rsa.pub']))
    authorized.chmod(0o600)
    for path in [keys, authorized]:
        os.chown(path, account.pw_uid, account.pw_gid)
    command('ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(RUN / 'host_ed25519'))
    config = (ROOT / 'sshd_fixture.conf').read_text().replace('/run/pageway-ssh-proof-20261129', str(RUN)).replace('pwysshproof20261129', USER)
    (RUN / 'sshd.conf').write_text(config)
    start_sshd()
    RUNTIME.mkdir(mode=0o755)
    shutil.copy2(ROOT / 'pageway-ssh', RUNTIME / 'pageway-ssh')
    (RUNTIME / 'pageway-ssh').chmod(0o755)
    shutil.copy2(ROOT / 'detect_ssh.py', RUNTIME / 'detect_ssh.py')
    shutil.copytree(ROOT / 'web', RUNTIME / 'web')
    unit = (ROOT / 'pageway-ssh.service').read_text()
    unit = unit.replace('User=pageway-ssh', f'User={USER}').replace('Group=pageway-ssh', f'Group={USER}')
    unit = unit.replace('EnvironmentFile=-/etc/pageway-ssh/environment', 'Environment=PAGEWAY_SSH_PORT=22273')
    unit = unit.replace('/usr/lib/pageway-ssh/detect_ssh.py', str(RUNTIME / 'detect_ssh.py'))
    unit = unit.replace('ExecStart=/usr/bin/pageway-ssh', f'ExecStart={RUNTIME}/pageway-ssh --static {RUNTIME}/web --cert-dir {DATA}')
    unit = unit.replace('StateDirectory=pageway-ssh\n', 'StateDirectory=pageway-ssh-product-20261130\n')
    UNIT.write_text(unit)
    command('systemd-analyze', 'verify', str(UNIT))
    command('systemctl', 'daemon-reload')
    command('systemctl', 'start', UNIT.name)
    command('systemctl', 'show', UNIT.name, '-p', 'ActiveState', '-p', 'User', '-p', 'ExecMainStatus')
    command('ssh-keygen', '-lf', str(RUN / 'host_ed25519.pub'))


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--cleanup', action='store_true')
    parser.add_argument('--rotate-key', action='store_true')
    args = parser.parse_args()
    if os.geteuid() != 0:
        parser.error('Only the authorized isolated Debian test fixture is supported.')
    if args.cleanup:
        cleanup()
    elif args.rotate_key:
        rotate()
    else:
        setup()
