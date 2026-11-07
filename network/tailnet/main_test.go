package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestProxyKeepsRemoteRequestsRemote(t *testing.T) {
	seen := make(chan *http.Request, 1)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen <- r.Clone(r.Context())
		w.WriteHeader(204)
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	req := httptest.NewRequest("POST", "https://tot.fixture.ts.net/api/machines/network", strings.NewReader("{}"))
	req.RemoteAddr = "100.64.0.2:4567"
	req.Header.Set("X-Forwarded-For", "127.0.0.1")
	req.Header.Set("Forwarded", "for=127.0.0.1")
	req.Header.Set("Tailscale-User-Login", "spoof@example.com")
	req.Header.Set("Authorization", "Bearer paired-device-fixture")
	response := httptest.NewRecorder()
	proxyFor(target).ServeHTTP(response, req)
	got := <-seen
	if got.Host != "tot.fixture.ts.net" || got.Header.Get("X-Forwarded-For") != "100.64.0.2" || got.Header.Get("X-Forwarded-Proto") != "https" || got.Header.Get("X-Forwarded-Host") != "tot.fixture.ts.net" {
		t.Fatal("remote origin was not preserved", got.Header)
	}
	if got.Header.Get("Forwarded") != "" || got.Header.Get("Tailscale-User-Login") != "" {
		t.Fatal("spoofed identity survived")
	}
	if got.Header.Get("Authorization") != "Bearer paired-device-fixture" {
		t.Fatal("pairing credential was lost")
	}
}

func TestProxyStreamsBeforeRequestCompletes(t *testing.T) {
	release := make(chan struct{})
	defer close(release)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	proxy := httptest.NewServer(proxyFor(target))
	defer proxy.Close()
	client := &http.Client{Timeout: 2 * time.Second}
	response, err := client.Get(proxy.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	line, err := bufio.NewReader(response.Body).ReadString('\n')
	if err != nil || line != "data: first\n" {
		t.Fatalf("stream was buffered: %q %v", line, err)
	}
}

func TestProxyRetainsDuplexUpgrades(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, buffer, err := w.(http.Hijacker).Hijack()
		if err != nil {
			return
		}
		defer conn.Close()
		_, _ = buffer.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: tot-fixture\r\n\r\n")
		_ = buffer.Flush()
		data := make([]byte, 4)
		if _, err := io.ReadFull(buffer, data); err != nil {
			return
		}
		_, _ = conn.Write(data)
	}))
	defer upstream.Close()
	target, _ := url.Parse(upstream.URL)
	proxy := httptest.NewServer(proxyFor(target))
	defer proxy.Close()
	address, _ := url.Parse(proxy.URL)
	conn, err := net.DialTimeout("tcp", address.Host, time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(2 * time.Second))
	_, _ = fmt.Fprintf(conn, "GET /stream HTTP/1.1\r\nHost: tot.fixture.ts.net\r\nConnection: Upgrade\r\nUpgrade: tot-fixture\r\n\r\n")
	reader := bufio.NewReader(conn)
	response, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	if response.StatusCode != 101 {
		t.Fatal(response.Status)
	}
	_, _ = conn.Write([]byte("ping"))
	data := make([]byte, 4)
	if _, err := io.ReadFull(reader, data); err != nil {
		t.Fatal(err)
	}
	if string(data) != "ping" {
		t.Fatal(string(data))
	}
}
