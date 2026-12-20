#!/usr/bin/env python3
"""One Caddy gateway per host. Linux, Python 3.9+, Docker Compose."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import tempfile
import time

HOME = Path("/opt/site-gateway")
SOURCE = Path(__file__).resolve().parent
EDGE = "site-gateway-edge"
PROJECT = "site-gateway"
LABEL = "org.site-gateway.site"
VERSION = "site-gateway/v1"
DOMAIN = re.compile(r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})")
NAME = re.compile(r"[a-z][a-z0-9-]{0,39}")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def atomic(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as f:
        temp = Path(f.name)
        f.write(data)
        f.flush()
        os.fsync(f.fileno())
    try:
        os.replace(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def check_site(name, domain, port):
    require(NAME.fullmatch(name), "站点 ID 只能用小写字母、数字和短横线，且以字母开头")
    require(len(domain) <= 253 and DOMAIN.fullmatch(domain), "需要单个完整域名")
    require(isinstance(port, int) and 1 <= port <= 65535, "端口无效")


def check_compose(model, name):
    """Check the merged result, including user overrides, before starting anything."""
    require(model.get("name") != PROJECT, "站点不能使用公共网关的项目名称")
    if name == "weather":
        require(model.get("name") != "kosmoyonder", "逐光天气不能使用摄影集的项目名称")
    link = model.get("networks", {}).get("gateway", {})
    require(link.get("external") and link.get("name") == "site-gw-" + name,
            "共享接入网络名称错误")
    services = model["services"]
    for key, item in services.items():
        require(not item.get("ports") and not item.get("network_mode"),
                f"共享模式下 {key} 不能发布端口或覆盖网络模式")
        if key != "caddy":
            require("gateway" not in item.get("networks", {}), f"{key} 不能加入接入网络")
    edge = services["caddy"]
    require("gw-" + name in edge["networks"]["gateway"]["aliases"], "站点别名缺失")
    require(any(v.get("target") == "/etc/caddy/Caddyfile" and
                Path(v.get("source", "")).name == "Caddyfile.shared" and v.get("read_only")
                for v in edge["volumes"]), "站点代理未启用共享配置")


def render(sites):
    # The registry and the live configuration always move as one atomic file.
    lines = ["# " + json.dumps(sites, sort_keys=True, separators=(",", ":")),
             "import cloudflare.caddy", ""]
    for name, site in sorted(sites.items()):
        domain, port, cert = site["domain"], site["port"], site.get("cert")
        check_site(name, domain, port)
        lines.append(domain + " {")
        if cert:
            require(re.fullmatch("[0-9a-f]{64}", cert), "证书指纹无效")
            lines += [f"  tls /etc/caddy/{cert}.pem /etc/caddy/{cert}.key",
                      "  import cloudflare_only"]
        client = "{client_ip}" if cert else "{remote_host}"
        lines += [f"  reverse_proxy gw-{name}:{port} {{",
                  "    header_up X-Site-Client " + client,
                  "    header_up X-Forwarded-For " + client,
                  "  }", "}", ""]
    return "\n".join(lines).encode()


def docker(*args):
    result = subprocess.run(["docker", "--context", "default", *args], check=True,
                            text=True, stdout=subprocess.PIPE)
    return result.stdout.strip()


def compose(*args):
    return docker("compose", "-p", PROJECT, "-f", str(HOME / "compose.yaml"), *args)


def initialize():
    require(not HOME.is_symlink(), "网关目录不能是符号链接")
    HOME.mkdir(mode=0o700, exist_ok=True)
    require(HOME.stat().st_uid == 0 and HOME.stat().st_mode & 0o022 == 0,
            "公共网关目录必须归 root 所有且禁止其他用户写入")
    marker = HOME / ".gateway-v1"
    if not marker.exists():
        require(not any(HOME.iterdir()), "公共网关目录已被其他文件占用，未覆盖")
        (HOME / "config").mkdir()
        for item in ("gateway.py", "compose.yaml"):
            atomic(HOME / item, (SOURCE / item).read_bytes())
        atomic(HOME / "config/cloudflare.caddy", (SOURCE / "cloudflare.caddy").read_bytes())
        atomic(HOME / "config/Caddyfile", render({}))
        atomic(marker, VERSION.encode())
    require(marker.read_text() == VERSION, "网关版本不兼容")
    require((HOME / "compose.yaml").read_bytes() == (SOURCE / "compose.yaml").read_bytes(),
            "网关 Compose 定义不一致，请先单独维护公共网关")


def edge_info():
    ids = docker("ps", "-aq", "--filter", f"name=^/{EDGE}$")
    if not ids:
        return None
    info = json.loads(docker("inspect", EDGE))[0]
    labels = info["Config"]["Labels"]
    require(labels.get("com.docker.compose.project") == PROJECT and
            labels.get("com.docker.compose.service") == "edge" and
            labels.get("com.docker.compose.project.working_dir") == str(HOME),
            "同名容器属于其他部署，未修改")
    return info


def check_ports():
    for family, port in [(socket.SOCK_STREAM, 80), (socket.SOCK_STREAM, 443),
                         (socket.SOCK_DGRAM, 443)]:
        with socket.socket(socket.AF_INET, family) as sock:
            try:
                sock.bind(("0.0.0.0", port))
            except OSError as error:
                protocol = "TCP" if family == socket.SOCK_STREAM else "UDP"
                raise ValueError(f"{protocol} {port} 不可用，未停止其他网站") from error


def connect(name):
    net = "site-gw-" + name
    if not docker("network", "ls", "--filter", f"name=^{net}$", "-q"):
        docker("network", "create", "--driver", "bridge", "--label", LABEL + "=" + name, net)
    info = json.loads(docker("network", "inspect", net))[0]
    require((info.get("Labels") or {}).get(LABEL) == name and info["Driver"] == "bridge",
            "同名网络不属于此站点")
    if not any(c["Name"] == EDGE for c in (info.get("Containers") or {}).values()):
        docker("network", "connect", net, EDGE)


def caddy(action, filename):
    docker("exec", EDGE, "caddy", action, "--config", "/etc/caddy/" + filename,
           "--adapter", "caddyfile")


def commit(folder, sites, command=caddy):
    live, candidate = folder / "Caddyfile", folder / "Caddyfile.next"
    old = live.read_bytes()
    new = render(sites)
    atomic(candidate, new)
    try:
        command("validate", candidate.name)
        os.replace(candidate, live)
        try:
            command("reload", live.name)
        except BaseException:
            atomic(live, old)
            command("reload", live.name)
            raise
    finally:
        candidate.unlink(missing_ok=True)


def checked_target(sites, name, domain, port, owner):
    check_site(name, domain, port)
    for key, item in sites.items():
        if key == name:
            require(item["domain"] == domain and item["owner"] == owner,
                    "站点 ID 已绑定其他目录或域名，请先从原目录解绑")
        else:
            require(item["domain"] != domain, "该域名已绑定其他站点")


def manage(args):
    folder = HOME / "config"
    live = (folder / "Caddyfile").read_bytes()
    sites = json.loads(live.splitlines()[0][2:])
    require(render(sites) == live, "网关配置与登记信息不一致，已停止")
    if args.action == "status":
        print("网关运行中" if (edge_info() or {}).get("State", {}).get("Running") else "网关未运行")
        for key, item in sorted(sites.items()):
            print(key, item["domain"], "→", f"gw-{key}:" + str(item["port"]))
        return
    name = args.name
    owner = hashlib.sha256(os.fsencode(Path.cwd().resolve())).hexdigest()
    if name:
        checked_target(sites, name, args.domain, args.port, owner)
    if args.action == "remove" and name not in sites:
        return
    info = edge_info()
    if not info or not info["State"]["Running"]:
        check_ports()
        compose("up", "-d", "--no-recreate", "edge")
        require((edge_info() or {}).get("State", {}).get("Running"),
                "网关启动失败，请检查 80/443 是否已被占用")
        for attempt in range(20):
            try:
                docker("exec", EDGE, "wget", "-qO", "/dev/null", "http://127.0.0.1:2019/config/")
                break
            except subprocess.CalledProcessError:
                if attempt == 19:
                    raise
                time.sleep(0.5)
    for key in sites:
        if key != name:
            connect(key)
    if args.action == "sync":
        commit(folder, sites)
        return
    if args.action == "remove":
        del sites[name]
        commit(folder, sites)
        net = "site-gw-" + name
        if net in edge_info()["NetworkSettings"]["Networks"]:
            docker("network", "disconnect", net, EDGE)
        return
    connect(name)
    entry = {"domain": args.domain, "port": args.port, "owner": owner}
    if args.origin:
        pem, key = [(Path(args.origin) / ("origin." + ext)).read_bytes() for ext in ("pem", "key")]
        cert = hashlib.sha256(pem + key).hexdigest()
        atomic(folder / (cert + ".pem"), pem)
        atomic(folder / (cert + ".key"), key)
        entry["cert"] = cert
    sites[name] = entry
    if args.action == "prepare":
        candidate = folder / "Caddyfile.check"
        atomic(candidate, render(sites))
        try:
            caddy("validate", candidate.name)
        finally:
            candidate.unlink(missing_ok=True)
    else:
        commit(folder, sites)


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("check-compose").add_argument("name")
    for action in ("status", "sync", "prepare", "apply", "remove"):
        sub = commands.add_parser(action)
        if action not in ("status", "sync"):
            sub.add_argument("name")
            sub.add_argument("domain", type=str.lower)
            sub.add_argument("--port", type=int, default=8080)
            sub.add_argument("--origin", type=Path, help="Cloudflare-only, origin.pem + origin.key")
    args = parser.parse_args()
    if args.action == "check-compose":
        check_compose(json.load(sys.stdin), args.name)
        return
    import fcntl
    if args.action in ("sync", "status"):
        args.name = None
    require(os.geteuid() == 0, "请使用 sudo python3")
    os.umask(0o077)
    for key in ("DOCKER_HOST", "DOCKER_CONTEXT", "COMPOSE_FILE", "COMPOSE_PROJECT_NAME",
                "COMPOSE_PROFILES", "COMPOSE_ENV_FILES"):
        os.environ.pop(key, None)
    with open("/run/lock/site-gateway.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if args.action in ("status", "remove"):
            require((HOME / ".gateway-v1").exists(), "公共网关未初始化")
        initialize()
        manage(args)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print("公共网关操作失败：", exc, file=sys.stderr)
        sys.exit(1)
