import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("detect_ssh", Path(__file__).resolve().parents[1] / "packaging" / "detect_ssh.py")
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class DetectSshTests(unittest.TestCase):
    def test_custom_port_and_dual_stack(self):
        text = 'LISTEN 0 128 0.0.0.0:22022 0.0.0.0:* users:(("sshd",pid=123,fd=3))\nLISTEN 0 128 [::]:22022 [::]:* users:(("sshd",pid=123,fd=4))'
        self.assertEqual(module.parse_listeners(text, set(), lambda _pid: "/usr/sbin/sshd"), [("127.0.0.1", 22022), ("::1", 22022)])

    def test_ignores_unrelated_or_impersonating_process(self):
        text = 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=123,fd=3))'
        self.assertEqual(module.parse_listeners(text, set(), lambda _pid: "/tmp/sshd"), [])

    def test_socket_activation_matches_only_ssh_socket(self):
        text = 'LISTEN 0 128 [::]:2222 [::]:* users:(("systemd",pid=1,fd=3))\nLISTEN 0 128 [::]:80 [::]:* users:(("systemd",pid=1,fd=4))'
        self.assertEqual(module.parse_listeners(text, {2222}, lambda _pid: ""), [("::1", 2222)])

    def test_does_not_rewrite_external_only_binding(self):
        text = 'LISTEN 0 128 192.168.10.127:22022 0.0.0.0:* users:(("sshd",pid=123,fd=3))'
        self.assertEqual(module.parse_listeners(text, set(), lambda _pid: "/usr/sbin/sshd"), [])

    def test_ambiguous_ports_are_not_guessed(self):
        rows = 'LISTEN 0 128 127.0.0.1:22 0.0.0.0:* users:(("sshd",pid=123,fd=3))\nLISTEN 0 128 127.0.0.1:22022 0.0.0.0:* users:(("sshd",pid=123,fd=4))'
        with patch.object(module, "command", side_effect=["ActiveState=inactive", rows]), patch.object(module, "executable", return_value="/usr/sbin/sshd"):
            with self.assertRaisesRegex(module.DetectionError, "Multiple SSH ports"):
                module.detect()

    def test_explicit_port_is_verified(self):
        rows = 'LISTEN 0 128 127.0.0.1:22022 0.0.0.0:* users:(("sshd",pid=123,fd=3))'
        with patch.object(module, "command", side_effect=["ActiveState=inactive", rows]), patch.object(module, "executable", return_value="/usr/sbin/sshd"), patch.object(module, "verify", return_value=True) as verify:
            result = module.detect(22022)
            self.assertEqual(result["port"], 22022)
            verify.assert_called_once_with(("127.0.0.1", 22022))

    def test_missing_socket_unit_does_not_hide_running_sshd(self):
        rows = 'LISTEN 0 128 127.0.0.1:22022 0.0.0.0:* users:(("sshd",pid=123,fd=3))'
        missing = module.subprocess.CompletedProcess([], 1, stdout="LoadState=not-found\nActiveState=inactive\n", stderr="Unit ssh.socket could not be found.")
        listeners = module.subprocess.CompletedProcess([], 0, stdout=rows, stderr="")
        with patch.object(module.subprocess, "run", side_effect=[missing, listeners]), patch.object(module, "executable", return_value="/usr/sbin/sshd"), patch.object(module, "verify", return_value=True):
            self.assertEqual(module.detect()["port"], 22022)

    def test_systemd_errors_are_not_ignored(self):
        failed = module.subprocess.CompletedProcess([], 1, stdout="", stderr="Failed to connect to bus")
        with patch.object(module.subprocess, "run", return_value=failed):
            with self.assertRaisesRegex(module.DetectionError, "systemctl"):
                module.detect()

    def test_fragmented_banner_is_read_with_a_bounded_deadline(self):
        with patch.object(module.socket, "create_connection") as create:
            connection = create.return_value.__enter__.return_value
            connection.recv.side_effect = [b"SSH-2.0-Open", b"SSH_9.2p1\r\n"]
            self.assertTrue(module.verify(("127.0.0.1", 22022)))
            self.assertEqual(connection.recv.call_count, 2)

    def test_incomplete_banner_is_rejected(self):
        with patch.object(module.socket, "create_connection") as create:
            connection = create.return_value.__enter__.return_value
            connection.recv.side_effect = [b"SSH-2.0-OpenSSH_", b""]
            self.assertFalse(module.verify(("127.0.0.1", 22022)))

    def test_endpoint_output_rejects_untrusted_directories(self):
        with self.assertRaisesRegex(module.DetectionError, "must be /run/"):
            module.write_endpoint({"host": "127.0.0.1", "port": 22}, Path("/tmp/pageway-ssh-endpoint.json"))

    def test_non_ssh_banner_is_rejected(self):
        rows = 'LISTEN 0 128 127.0.0.1:22022 0.0.0.0:* users:(("sshd",pid=123,fd=3))'
        with patch.object(module, "command", side_effect=["ActiveState=inactive", rows]), patch.object(module, "executable", return_value="/usr/sbin/sshd"), patch.object(module, "verify", return_value=False):
            with self.assertRaisesRegex(module.DetectionError, "did not become ready"):
                module.detect()


if __name__ == "__main__":
    unittest.main()
