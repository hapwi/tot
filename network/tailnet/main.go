// Tot's private transport. Application authorization remains in Tot's paired-device layer.
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"tailscale.com/tsnet"
)

type status struct {
	State   string `json:"state"`
	Address string `json:"address,omitempty"`
	AuthURL string `json:"authUrl,omitempty"`
	Error   string `json:"error,omitempty"`
}

func proxyFor(target *url.URL) http.Handler {
	return &httputil.ReverseProxy{
		FlushInterval: -1, // SSE/progress and streamed responses must not be buffered.
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(target)
			// Never let a remote request impersonate a local host-management request.
			for key := range p.Out.Header {
				if strings.HasPrefix(strings.ToLower(key), "tailscale-") {
					p.Out.Header.Del(key)
				}
			}
			p.SetXForwarded()
			p.Out.Header.Set("X-Forwarded-Proto", "https")
			p.Out.Header.Set("X-Forwarded-Host", p.In.Host)
			p.Out.Host = p.In.Host
		},
		ErrorLog: log.New(io.Discard, "", 0),
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			http.Error(w, "Tot is reconnecting on its host. Retry shortly.", http.StatusBadGateway)
		},
	}
}

func main() {
	dir := flag.String("state-dir", "", "Private persistent Tailscale state directory")
	hostname := flag.String("hostname", "", "Tot device name")
	upstream := flag.String("upstream", "", "Tot loopback HTTP origin")
	flag.Parse()
	target, err := url.Parse(*upstream)
	if err != nil || target.Scheme != "http" || target.Hostname() != "127.0.0.1" || target.Port() == "" || target.User != nil || target.Path != "" || target.RawQuery != "" || target.Fragment != "" || *dir == "" || *hostname == "" {
		fmt.Fprintln(os.Stderr, "A state directory, device name and loopback HTTP origin are required.")
		os.Exit(2)
	}
	if err := os.MkdirAll(*dir, 0700); err != nil {
		os.Exit(2)
	}
	if err := os.Chmod(*dir, 0700); err != nil {
		os.Exit(2)
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	// No orphaned network node if the owning Tot host exits unexpectedly.
	go func() { _, _ = io.Copy(io.Discard, os.Stdin); cancel() }()
	encoder := json.NewEncoder(os.Stdout)
	previous := ""
	emit := func(s status) {
		data, _ := json.Marshal(s)
		if string(data) != previous {
			_ = encoder.Encode(s)
			previous = string(data)
		}
	}
	emit(status{State: "starting"})
	node := &tsnet.Server{Dir: *dir, Hostname: *hostname, Logf: func(string, ...any) {}, UserLogf: func(string, ...any) {}}
	var closeOnce sync.Once
	closeNode := func() { closeOnce.Do(func() { _ = node.Close() }) }
	defer closeNode()
	go func() { <-ctx.Done(); closeNode() }()
	if err := node.Start(); err != nil {
		emit(status{State: "error", Error: "Tot could not start its private network. Turn it off and retry."})
		return
	}
	client, err := node.LocalClient()
	if err != nil {
		emit(status{State: "error", Error: "Tot could not inspect its private network. Turn it off and retry."})
		return
	}
	var listener net.Listener
	var serving *http.Server
	defer func() {
		if serving != nil {
			_ = serving.Close()
		}
	}()
	failures := make(chan error, 1)
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		readCtx, done := context.WithTimeout(ctx, 5*time.Second)
		state, readErr := client.StatusWithoutPeers(readCtx)
		done()
		if readErr != nil {
			emit(status{State: "connecting", Error: "Waiting for Tailscale. Check this host’s internet connection."})
		} else if state.BackendState != "Running" {
			phase, detail := "connecting", "Waiting for Tailscale to connect."
			if state.BackendState == "NeedsLogin" {
				phase, detail = "needs_login", "Sign in to connect Tot to your tailnet."
			}
			if state.BackendState == "NeedsMachineAuth" {
				phase, detail = "needs_approval", "Approve this Tot device in your Tailscale admin console."
			}
			emit(status{State: phase, AuthURL: state.AuthURL, Error: detail})
		} else if state.Self == nil || state.Self.DNSName == "" || state.CurrentTailnet == nil || !state.CurrentTailnet.MagicDNSEnabled || len(state.CertDomains) == 0 {
			emit(status{State: "needs_https", Error: "Enable MagicDNS and HTTPS certificates in your Tailscale DNS settings."})
		} else {
			dns := strings.TrimSuffix(state.Self.DNSName, ".")
			address := "https://" + dns
			if listener == nil {
				emit(status{State: "connecting", Error: "Preparing Tot’s private HTTPS certificate."})
				certCtx, certDone := context.WithTimeout(ctx, 20*time.Second)
				_, _, certErr := client.CertPair(certCtx, dns)
				certDone()
				if certErr != nil {
					emit(status{State: "needs_https", Error: "Could not obtain Tot’s HTTPS certificate. Check Tailscale DNS settings and this host’s internet connection; Tot will retry."})
				} else {
					// ListenTLS uses a background Up context. Up was confirmed above; cancellation
					// closes the node as well, so a concurrent disconnect cannot strand shutdown.
					listener, err = node.ListenTLS("tcp", ":443")
					if err != nil {
						emit(status{State: "error", Error: "Could not open Tot’s private HTTPS listener. Turn it off and retry."})
						return
					}
					serving = &http.Server{Handler: proxyFor(target), ReadHeaderTimeout: 10 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
					go func() { failures <- serving.Serve(listener) }()
				}
			}
			if listener != nil {
				emit(status{State: "ready", Address: address})
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-failures:
			emit(status{State: "error", Error: "Tot’s private HTTPS listener stopped. Turn it off and retry."})
			return
		case <-ticker.C:
		}
	}
}
