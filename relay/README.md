# proxyip-relay — self-owned ProxyIP relay

English | [简体中文](README.zh-CN.md)

A self-owned ProxyIP relay for edgetunnel-ipfilter: a single-file Go
program with no third-party dependencies. Run it on your own VPS, put
your relay domain/IP into the PROXYIP field in the admin panel, and
egress forwarding no longer passes through any third-party public relay.

## How it works

Compatible with the public ProxyIP convention: the Worker sends the
client's first packet to the relay as-is; the relay reads only the TLS
SNI (or the plain-HTTP Host header) to pick the target, dials it, and
pipes bytes both ways. TLS payloads stay end-to-end encrypted. The
relay **never logs targets** — only in-memory aggregate counters
(printed on SIGUSR1).

## Safety

- Private/reserved target addresses are refused (SSRF guard)
- Tunable connection cap, idle timeout, dial timeout
- Optional source IP/CIDR allowlist (`-allow-from`) — recommended
- The relay port is public: without an allowlist or firewall rules,
  anyone can use it as an open hop. Restrict sources.

## Deploy

```bash
go build -o proxyip-relay .
sudo install -m755 proxyip-relay /usr/local/bin/
sudo cp proxyip-relay.service /etc/systemd/system/
sudo systemctl enable --now proxyip-relay
```

Listens on :443 by default; use `-listen :8443` and enter
`your-domain:8443` in the panel. Flags: `-max-conns`, `-idle`,
`-dial-timeout`, `-allow-from` (see `-h`).

Keep your relay address in your own instance config only — never commit
it to a public repository.
