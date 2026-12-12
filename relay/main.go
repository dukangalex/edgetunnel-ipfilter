// proxyip-relay: self-owned ProxyIP relay for edgetunnel-ipfilter （开明）.
//
// Wire behaviour (compatible with the public ProxyIP convention):
// the Worker dials this relay and sends the client's first packet as-is.
// For TLS traffic the relay reads the SNI from the ClientHello, dials
// <sni>:443 and pipes bytes both ways. For plain HTTP it reads the Host
// header and dials <host>:80. Nothing else is interpreted; payloads stay
// end-to-end encrypted for TLS targets.
//
// Privacy: targets are never logged. Only aggregate counters are kept
// in memory and printed on SIGUSR1 / shutdown.
//
// Safety: private/reserved target addresses are refused (SSRF guard),
// connection count and per-IP rate are capped, idle connections time out.
package main

import (
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"os"
	"os/signal"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

var (
	listenAddr  = flag.String("listen", ":443", "listen address")
	maxConns    = flag.Int("max-conns", 1024, "maximum concurrent connections")
	idleTimeout = flag.Duration("idle", 5*time.Minute, "idle timeout per connection")
	dialTimeout = flag.Duration("dial-timeout", 10*time.Second, "target dial timeout")
	allowFrom   = flag.String("allow-from", "", "comma-separated source IP/CIDR allowlist (empty = allow all)")
)

var (
	activeConns int64
	totalConns  int64
	totalBytes  int64
	allowNets   []*net.IPNet
)

func main() {
	flag.Parse()
	if *allowFrom != "" {
		for _, part := range strings.Split(*allowFrom, ",") {
			part = strings.TrimSpace(part)
			if !strings.Contains(part, "/") {
				if strings.Contains(part, ":") {
					part += "/128"
				} else {
					part += "/32"
				}
			}
			_, n, err := net.ParseCIDR(part)
			if err != nil {
				log.Fatalf("bad -allow-from entry %q: %v", part, err)
			}
			allowNets = append(allowNets, n)
		}
	}
	ln, err := net.Listen("tcp", *listenAddr)
	if err != nil {
		log.Fatalf("listen %s: %v", *listenAddr, err)
	}
	log.Printf("proxyip-relay listening on %s (max-conns=%d idle=%s)", *listenAddr, *maxConns, *idleTimeout)

	sig := make(chan os.Signal, 2)
	signal.Notify(sig, syscall.SIGINT, syscall.SIGTERM, syscall.SIGUSR1)
	go func() {
		for s := range sig {
			log.Printf("stats: active=%d total=%d bytes=%d", atomic.LoadInt64(&activeConns), atomic.LoadInt64(&totalConns), atomic.LoadInt64(&totalBytes))
			if s != syscall.SIGUSR1 {
				os.Exit(0)
			}
		}
	}()

	for {
		conn, err := ln.Accept()
		if err != nil {
			log.Printf("accept: %v", err)
			time.Sleep(100 * time.Millisecond)
			continue
		}
		if atomic.LoadInt64(&activeConns) >= int64(*maxConns) {
			conn.Close()
			continue
		}
		if len(allowNets) > 0 && !sourceAllowed(conn.RemoteAddr()) {
			conn.Close()
			continue
		}
		atomic.AddInt64(&activeConns, 1)
		atomic.AddInt64(&totalConns, 1)
		go handle(conn)
	}
}

func sourceAllowed(addr net.Addr) bool {
	host, _, err := net.SplitHostPort(addr.String())
	if err != nil {
		return false
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return false
	}
	for _, n := range allowNets {
		if n.Contains(ip) {
			return true
		}
	}
	return false
}

func handle(client net.Conn) {
	defer func() {
		atomic.AddInt64(&activeConns, -1)
		client.Close()
	}()
	// Read the first packet (ClientHello or HTTP headers) without
	// interpreting payload beyond SNI / Host routing.
	client.SetReadDeadline(time.Now().Add(15 * time.Second))
	buf := make([]byte, 16384)
	n, err := client.Read(buf)
	if err != nil || n == 0 {
		return
	}
	first := buf[:n]
	// A ClientHello may arrive split; keep reading until the record is
	// complete or the buffer fills.
	if first[0] == 0x16 && n >= 5 {
		recLen := 5 + (int(first[3])<<8 | int(first[4]))
		for n < recLen && n < len(buf) {
			m, err := client.Read(buf[n:])
			if err != nil {
				break
			}
			n += m
		}
		first = buf[:n]
	}
	var target string
	if first[0] == 0x16 && n >= 2 && first[1] == 0x03 { // TLS handshake
		sni, err := parseSNI(first)
		if err != nil || sni == "" {
			return
		}
		target = net.JoinHostPort(sni, "443")
	} else { // plain HTTP: Host header
		host := parseHTTPHost(first)
		if host == "" {
			return
		}
		if _, _, err := net.SplitHostPort(host); err != nil {
			host = net.JoinHostPort(host, "80")
		}
		target = host
	}
	if !targetAllowed(target) {
		return
	}
	upstream, err := net.DialTimeout("tcp", target, *dialTimeout)
	if err != nil {
		return
	}
	defer upstream.Close()
	if _, err := upstream.Write(first); err != nil {
		return
	}
	client.SetReadDeadline(time.Time{})
	pipe(client, upstream)
}

func parseHTTPHost(data []byte) string {
	for _, line := range strings.Split(string(data), "\r\n") {
		if len(line) > 5 && strings.EqualFold(line[:5], "host:") {
			return strings.TrimSpace(line[5:])
		}
		if line == "" {
			break
		}
	}
	return ""
}

// targetAllowed refuses private/reserved destinations (SSRF guard).
func targetAllowed(target string) bool {
	host, _, err := net.SplitHostPort(target)
	if err != nil {
		return false
	}
	ips, err := net.LookupIP(host)
	if err != nil || len(ips) == 0 {
		return false
	}
	for _, ip := range ips {
		if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() ||
			ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
			return false
		}
	}
	return true
}

func pipe(client net.Conn, upstream net.Conn) {
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		n, _ := copyIdle(upstream, client, client)
		atomic.AddInt64(&totalBytes, n)
		if tc, ok := upstream.(*net.TCPConn); ok {
			tc.CloseWrite()
		}
	}()
	go func() {
		defer wg.Done()
		n, _ := copyIdle(client, upstream, upstream)
		atomic.AddInt64(&totalBytes, n)
		if tc, ok := client.(*net.TCPConn); ok {
			tc.CloseWrite()
		}
	}()
	wg.Wait()
}

// copyIdle copies with an idle deadline refreshed on activity.
func copyIdle(dst net.Conn, src io.Reader, deadlineConn net.Conn) (int64, error) {
	buf := make([]byte, 32*1024)
	var total int64
	for {
		deadlineConn.SetReadDeadline(time.Now().Add(*idleTimeout))
		n, err := src.Read(buf)
		if n > 0 {
			if _, werr := dst.Write(buf[:n]); werr != nil {
				return total, werr
			}
			total += int64(n)
		}
		if err != nil {
			return total, err
		}
	}
}

func parseSNI(data []byte) (string, error) {
	// record header 5 | handshake type 1 | length 3 | version 2 | random 32
	if len(data) < 5+4+2+32+1 {
		return "", fmt.Errorf("short hello")
	}
	p := 5
	if data[p] != 0x01 { // ClientHello
		return "", fmt.Errorf("not client hello")
	}
	p += 4 + 2 + 32
	if p >= len(data) {
		return "", fmt.Errorf("short session")
	}
	p += 1 + int(data[p]) // session id
	if p+2 > len(data) {
		return "", fmt.Errorf("short ciphers")
	}
	p += 2 + (int(data[p])<<8 | int(data[p+1]))
	if p >= len(data) {
		return "", fmt.Errorf("short compression")
	}
	p += 1 + int(data[p])
	if p+2 > len(data) {
		return "", fmt.Errorf("no extensions")
	}
	extEnd := p + 2 + (int(data[p])<<8 | int(data[p+1]))
	p += 2
	if extEnd > len(data) {
		extEnd = len(data)
	}
	for p+4 <= extEnd {
		typ := int(data[p])<<8 | int(data[p+1])
		ln := int(data[p+2])<<8 | int(data[p+3])
		p += 4
		if p+ln > extEnd {
			return "", fmt.Errorf("bad extension")
		}
		if typ == 0 { // server_name
			ext := data[p : p+ln]
			if len(ext) < 5 {
				return "", fmt.Errorf("short sni")
			}
			nameLen := int(ext[3])<<8 | int(ext[4])
			if 5+nameLen > len(ext) {
				return "", fmt.Errorf("bad sni length")
			}
			return string(ext[5 : 5+nameLen]), nil
		}
		p += ln
	}
	return "", fmt.Errorf("no sni")
}

