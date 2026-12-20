# 多网站公共网关

适用于同一台 Linux 主机上的多个独立站点。使用本机 Docker 的 default 上下文、Python 3.9+ 和支持 `!reset`、`!override` 的 Compose（2.24.4 或更高版本）。共享网关的 Caddy 对外监听 TCP 80、443 和 UDP 443。安装器会检查端口归属。主机已由 Nginx、宝塔或其他程序占用这些端口时，需要先自行安排迁移。

## 现有两个项目

从各自的源码根目录执行。命令适用于含本次修改的代码，两个项目的安装顺序不限。

| 操作 | 逐光天气 | 光屿摄影作品集 |
| --- | --- | --- |
| 首次共享安装 | `sudo bash scripts/install.sh --shared --direct` | `sudo bash deploy.sh install --shared --direct` |
| 首次独立安装 | `sudo bash scripts/install.sh --standalone --direct` | `sudo bash deploy.sh install --standalone --direct` |
| 查看状态 | `sudo bash scripts/status.sh` | `sudo bash deploy.sh status` |
| 更新 | `sudo bash scripts/update.sh` | `sudo bash deploy.sh update` |
| 移除本站 | `sudo bash scripts/uninstall.sh` | `sudo bash deploy.sh uninstall` |

- 共享模式下两个项目都内置同一份网关工具，首个项目自动初始化 `/opt/site-gateway`，后续项目只注册自己的域名。每个站点保留一个不发布端口的内部 HTTP 代理，负责网站自己的 API 路由、请求限制等规则。每个站点有专用接入网络，数据库不加入。公共网关不挂载 Docker 套接字。
- 新安装默认使用域名直连（`--direct`）。两个域名可以指向同一个公网 IPv4。仅在服务器 IPv6 可达时添加 AAAA 记录。确保 TCP 80/443 可达，Caddy 通过 ACME 自动申请并续期公开证书。共享网关的证书保存在 `/opt/site-gateway/data`，独立部署沿用站点自身的 Caddy 数据卷。
- 每个域名可单独将 `--direct` 换成 `--cloudflare`。开启橙云、Full (strict) 并为后台和 API 绕过缓存。准备仅覆盖本站的源站 PEM 证书和无密码私钥。逐光天气保留原导入向导，摄影集按提示输入服务器文件路径。代理模式只允许 Cloudflare 回源。使用的源站证书需自行管理到期与更换。避免使用覆盖其他直连域名的通配证书。
- 访问方式随站点保存在逐光天气 `.env.production.access` 和摄影集 `.deployment/site-access`，请连同站点数据一起备份。未记录访问方式的旧站按原配置识别，逐光天气沿用 Cloudflare，摄影集沿用直连。重复安装与升级不会静默切换。保留逐光天气的 API 路由和后台禁缓存、摄影集的 210 MiB 请求上限及实例检查。
- 首次交互安装可直接选择 1 独立或 2 共享。自动化调用请显式指定模式，非交互式未指定时保持原独立行为。模式分别保存在 `.env.production.mode` 和 `.deployment/site-mode`。没有模式记录但已有配置的旧实例保持独立模式，切换参数不会迁移或接管运行中的网站。
- 使用原有安装目录执行更新。自动更新会从各自的 Git 远端获取代码，确认远端已经包含网关版本后再用。逐光天气恢复安装使用 `sudo bash scripts/resume-install.sh`。不要在共享模式下单独使用基础 Compose 配置启动站点。
- 移除操作要求输入 STOP。摄影集保留数据。逐光天气如需保留数据，第二次确认直接回车。只有明确输入 DELETE_DATA 才删除本站数据卷。两者均保留公共网关、其他站点和外部接入网络。只停止摄影集时保持路由，重新启动时自动恢复。

## 接入第三个网站

假设网站 ID 为 blog，域名为 blog.example.com，容器内服务监听 8080。使用自己的域名，解析到同一服务器。以下命令都在新网站的固定目录中运行。不要把同一网站换到其他目录注册。

1. 首次单独启用网关时，可把这份工具放到 `/opt/site-gateway-src`，运行 `sudo python3 /opt/site-gateway-src/gateway.py sync`。已有站点初始化过网关则跳过此步。保留 `/opt/site-gateway` 作为运行目录。
2. 声明外部网络与唯一别名。示例是已有 Compose 的片段，保留原镜像与业务网络，删除原有公网端口映射，数据库只连接业务网络。

```yaml
services:
  web:
    networks:
      default: {}
      ingress:
        aliases: [gw-blog]
networks:
  ingress:
    external: true
    name: site-gw-blog
```

3. 预检、启动、登记并验证域名。

```bash
sudo python3 /opt/site-gateway/gateway.py prepare blog blog.example.com --port 8080 &&
sudo docker compose up -d --wait &&
sudo python3 /opt/site-gateway/gateway.py apply blog blog.example.com --port 8080 &&
curl -fsS -o /dev/null https://blog.example.com/
```

使用其他站点 ID 时同步替换命令、网络名和别名。服务要监听容器网络接口。生产站点应加健康检查。默认办理公开证书。仅接受 Cloudflare 来源的网站可以在 prepare 和 apply 两步都加 `--origin /受限证书目录`，目录中需有 `origin.pem` 与 `origin.key`。不要把证书、私钥和部署状态提交到版本库。

4. 需要下线时从该站点原目录运行 `sudo python3 /opt/site-gateway/gateway.py remove blog blog.example.com`，之后仅停止自己的项目。

## 运维

- `sudo python3 /opt/site-gateway/gateway.py status` 查看站点和容器运行状态。网关不会自动接管同名容器、同名网络、其他目录或已绑定的域名。
- `sudo python3 /opt/site-gateway/gateway.py sync` 在网关容器重建后重新连接已登记的接入网络并校验、重载配置。网站升级只重新加载路由。网关镜像版本和网关工具由管理员单独维护。
- 站点登记与路由共同存放在 `/opt/site-gateway/config/Caddyfile`。不要手工编辑此文件。修改时加锁，先通过 Caddy 校验再原子替换，重载失败会恢复上一份配置。此回滚只覆盖网关配置。应用镜像、数据库迁移、外部证书签发或 DNS 仍需分别检查。
- 加密备份整个 `/opt/site-gateway`（包含私钥、证书和 ACME 状态），并分别备份逐光天气的生产环境文件、证书、数据库和地形数据，以及摄影集的整个 `.deployment`。恢复时使用相同目录、保留权限，在 Docker 就绪后执行 sync，并逐站检查 HTTPS 和登录。外部网络与未使用的历史证书会保留，确认已无站点依赖后再单独清理。
- 站点的内部 HTTP 代理只用于专用接入网络，不可直接对公网发布。不要清理其他项目的数据卷或运行全局 Docker 清理命令。

## 本地检查

在项目源码根目录可运行 `python3 -B deploy/site-gateway/test_gateway.py`、`bash deploy/site-gateway/test_modes.sh` 和 `python3 -B deploy/site-gateway/test_compose.py`。最后一项仅需 Docker Compose 命令行，默认使用 docker compose。逐光天气还提供 `python3 -B scripts/test-shared-proxy.py /path/to/caddy /path/to/openssl /path/to/portfolio`，使用一次性证书、本地随机端口和模拟上游服务。
