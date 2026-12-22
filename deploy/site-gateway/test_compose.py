"""Render Compose locally, with no Docker daemon or credentials."""
from pathlib import Path
import json
import os
import subprocess
import sys
import gateway

root = Path(__file__).resolve().parents[2]
if not (root / "deploy/compose.shared.yaml").exists():
    # The standalone gateway distribution can validate itself without a site checkout.
    cmd = sys.argv[1:] or ["docker", "compose"]
    subprocess.run(cmd + ["-f", str(gateway.SOURCE / "compose.yaml"), "config", "--quiet"], check=True)
    sys.exit(0)
weather = (root / "docker-compose.prod.yml").is_file()
name = "weather" if weather else "portfolio"
cmd = sys.argv[1:] or ["docker", "compose"]
env = dict(os.environ, DOMAIN="test.example.org", DEPLOYMENT_ID="a"*32)
env.pop("COMPOSE_PROJECT_NAME", None)


def config(args):
    return json.loads(subprocess.check_output(cmd + args + ["config", "--no-env-resolution",
                          "--format", "json"], cwd=root, env=env))


base = ["--env-file", "deploy/env.production.template", "-f", "docker-compose.prod.yml"] if weather else [
    "-p", "kosmoyonder", "-f", "deploy/compose.yaml"]
shared = config(base + ["-f", "deploy/compose.shared.yaml"])
gateway.check_compose(shared, name)
standalone = config(base if weather else base + ["--profile", "setup"])
if not weather:
    tls = config(base + ["-f", "deploy/compose.tls.yaml"])
    tls_mounts = {m["target"]: m for m in tls["services"]["caddy"]["volumes"]}
    assert tls_mounts["/etc/caddy/tls"]["read_only"]
    assert Path(tls_mounts["/etc/caddy/Caddyfile"]["source"]).name == "Caddyfile.tls"
    for folder in ("data", "backups"):
        app_mounts = {m["target"]: m["source"] for m in standalone["services"]["portfolio"]["volumes"]}
        init_mounts = {m["target"]: m["source"] for m in standalone["services"]["initialize"]["volumes"]}
        assert app_mounts["/app/" + folder] == init_mounts["/deployment/" + folder]
    cloud = config(base + ["-f", "deploy/compose.cloudflare.yaml"])
    caddy = cloud["services"]["caddy"]
    mounts = {m["target"]: m for m in caddy["volumes"]}
    assert Path(mounts["/etc/caddy/Caddyfile"]["source"]).name == "Caddyfile.cloudflare"
    assert mounts["/etc/caddy/origin"]["read_only"] and mounts["/etc/caddy/cloudflare.caddy"]["read_only"]
    assert caddy["ports"] == standalone["services"]["caddy"]["ports"]
    assert "/data" in mounts and "/config" in mounts
edge = config(["-f", "deploy/site-gateway/compose.yaml"])
for service in (standalone["services"]["caddy"], edge["services"]["edge"]):
    assert {int(p["published"]) for p in service["ports"]} == {80, 443}
assert "gateway" not in standalone["networks"]
assert set(shared["services"]["caddy"]["networks"]) == {"gateway", "app" if weather else "default"}
assert not any("docker.sock" in str(v) for v in edge["services"]["edge"]["volumes"])
if weather:
    assert shared["services"]["caddy"]["networks"]["app"] == standalone["services"]["caddy"]["networks"]["app"]
    assert shared["services"]["api"]["environment"]["API_TRUSTED_PROXIES"] == "172.30.80.2/32"
shared["services"]["caddy"]["ports"] = [{"published":"80"}]
try:
    gateway.check_compose(shared, name)
except ValueError:
    pass
else:
    raise AssertionError("Published site port accepted")
print(name, "standalone, shared, gateway and conflict checks passed")
