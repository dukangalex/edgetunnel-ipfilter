# proxyip-relay — 自有 ProxyIP 中继

[English](README.md) | 简体中文

开明（edgetunnel-ipfilter）的自有 ProxyIP 中继：单文件 Go 程序，无第三方依赖。
部署在你自己的 VPS 上后，在开明面板的 PROXYIP 输入框填入你的中继域名/IP，
出口转发就不再经过任何第三方公共中继。

## 原理

与公共 ProxyIP 约定兼容：Worker 把客户端首包原样发给中继；中继只读
TLS ClientHello 的 SNI（或明文 HTTP 的 Host 头）决定目标，拨号后双向透传。
TLS 流量内容端到端加密，中继看不到内容；本程序**不记录目标**，
只保留内存中的聚合计数（SIGUSR1 打印）。

## 安全

- 私有/保留地址目标一律拒绝（防 SSRF 滥用）
- 并发连接上限、空闲超时、拨号超时可调
- 可选来源 IP/CIDR 白名单（`-allow-from`），建议只放行你实例的出口
- 中继是公开端口，任何人都能用它转发——务必开白名单或防火墙限制来源，
  否则会被滥用为公共跳板

## 部署

```bash
go build -o proxyip-relay .
sudo install -m755 proxyip-relay /usr/local/bin/
sudo cp proxyip-relay.service /etc/systemd/system/
sudo systemctl enable --now proxyip-relay
```

默认监听 :443。改端口用 `-listen :8443`，面板里填 `你的域名:8443`。
参数：`-max-conns`、`-idle`、`-dial-timeout`、`-allow-from`，见 `-h`。

注意：中继地址只写进你自己的实例配置，不要提交进任何公开仓库。
