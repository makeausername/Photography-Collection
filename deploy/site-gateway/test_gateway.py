import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace

import gateway as gw


class GatewayTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.config = self.root / "config"
        self.config.mkdir()
        self.live = self.config / "Caddyfile"
        self.sites = {"photos": dict(domain="photos.example.org", port=8080, owner="one")}
        self.live.write_bytes(gw.render(self.sites))

    def test_bad_identifiers_and_takeovers(self):
        for ident, domain, port in [
            ("../web", "web.example.org", 80), ("x", "bad\n}", 80),
            ("x", "*.example.org", 80), ("x", "x.org", 65536),
            ("x", "photos.example.org", 80), ("photos", "other.org", 80),
            ("photos", "photos.example.org", 80)
        ]:
            with self.subTest(ident=ident, domain=domain), self.assertRaises(ValueError):
                gw.checked_target(self.sites, ident, domain, port, "two")
        gw.checked_target(self.sites, "photos", "photos.example.org", 80, "one")

    def test_failure_preserves_file_and_reloads_old_only_if_necessary(self):
        for problem in ["validate", "reload"]:
            calls = []
            def command(action, filename):
                calls.append(action)
                if action == problem and calls.count(action) == 1:
                    raise subprocess.CalledProcessError(1, action)
            with self.assertRaises(subprocess.CalledProcessError):
                gw.commit(self.config, {}, command)
            self.assertEqual(self.live.read_bytes(), gw.render(self.sites))
            self.assertFalse((self.config / "Caddyfile.next").exists())
            self.assertEqual(calls, ["validate"] if problem == "validate" else ["validate", "reload", "reload"])

    def test_lifecycle(self):
        args = SimpleNamespace(action="prepare", name="weather", domain="wx.example.org", port=8080,
                               origin=self.root)
        (self.root / "origin.pem").write_text("fixture")
        (self.root / "origin.key").write_text("fixture-key")
        edge = {"State": {"Running": True}, "NetworkSettings": {"Networks": {}}}
        with patch.object(gw, "HOME", self.root), patch.object(gw, "edge_info", return_value=edge), \
             patch.object(gw, "connect"), patch.object(gw, "docker", return_value="") as docker:
            gw.manage(args)
            self.assertEqual(self.live.read_bytes(), gw.render(self.sites))
            args.action = "apply"
            gw.manage(args)
            before = self.live.read_bytes()
            self.assertIn(b"import cloudflare_only", before)
            self.assertNotIn(b"fixture-key", before)
            self.assertIn(b"gw-photos:", before)
            gw.manage(args)
            self.assertEqual(before, self.live.read_bytes())
            args.action = "remove"
            gw.manage(args)
            gw.manage(args)
            self.assertEqual(self.live.read_bytes(), gw.render(self.sites))
            self.assertNotIn("down", str(docker.call_args_list))

    def test_network_ownership(self):
        foreign = json.dumps([{"Driver": "bridge", "Labels": {}}])
        with patch.object(gw, "docker", side_effect=["abc", foreign]) as docker:
            with self.assertRaises(ValueError):
                gw.connect("photos")
            self.assertEqual(docker.call_count, 2)

    def test_sync_restores_networks_after_recreation(self):
        states = [None, {"State": {"Running": True}}]
        with patch.object(gw, "HOME", self.root), patch.object(gw, "edge_info", side_effect=states), \
             patch.object(gw, "check_ports"), patch.object(gw, "connect") as connect, \
             patch.object(gw, "docker", return_value=""), patch.object(gw, "compose") as compose:
            gw.manage(SimpleNamespace(action="sync", name=None))
            compose.assert_called_once_with("up", "-d", "--no-recreate", "edge")
            connect.assert_called_once_with("photos")
            self.assertEqual(self.live.read_bytes(), gw.render(self.sites))

    def test_foreign_container_is_untouched(self):
        foreign = json.dumps([{"Config": {"Labels": {"com.docker.compose.project": "other"}}}])
        with patch.object(gw, "docker", side_effect=["abc", foreign]) as docker:
            with self.assertRaises(ValueError):
                gw.edge_info()
            self.assertEqual(docker.call_count, 2)

    def test_refuses_unregistered_manual_edits(self):
        self.live.write_bytes(gw.render(self.sites) + b"arbitrary change")
        with patch.object(gw, "HOME", self.root), patch.object(gw, "docker") as docker:
            with self.assertRaises(ValueError):
                gw.manage(SimpleNamespace(action="sync", name=None))
            docker.assert_not_called()


if __name__ == "__main__":
    unittest.main()
