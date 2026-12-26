package handlers

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"

	"connectrpc.com/connect"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/AppleGamer22/raker/shared"
	"github.com/charmbracelet/log"
)

// shareURLHosts lists the hosts whose shortened share URLs may be resolved.
var shareURLHosts = map[string]struct{}{
	"instagram.com":   {},
	"instagr.am":      {},
	"tiktok.com":      {},
	"m.tiktok.com":    {},
	"vm.tiktok.com":   {},
	"vt.tiktok.com":   {},
	"lite.tiktok.com": {},
	"threads.com":     {},
	"threads.net":     {},
	"vs.co":           {},
	"vsco.co":         {},
	"snapchat.com":    {},
	"t.snapchat.com":  {},
}

// shareHostAllowed reports whether the given share URL host may be resolved.
// IP literals are rejected so the endpoint cannot be abused as a port scanner.
func shareHostAllowed(host string) bool {
	host = strings.ToLower(host)
	host = strings.TrimPrefix(host, "www.")
	if net.ParseIP(host) != nil {
		return false
	}
	_, ok := shareURLHosts[host]
	return ok
}

// shareRedirectPolicy caps the redirect chain and refuses to leave http(s).
func shareRedirectPolicy(request *http.Request, via []*http.Request) error {
	if request.URL.Scheme != "http" && request.URL.Scheme != "https" {
		return fmt.Errorf("refusing to follow a %s redirect", request.URL.Scheme)
	}
	if len(via) >= 5 {
		return errors.New("stopped after 5 redirects")
	}
	return nil
}

// resolveShareURL follows the redirects of a shortened share URL and returns
// the final URL, e.g. https://vt.tiktok.com/ZSxxx -> https://www.tiktok.com/@owner/video/123.
// The response body is discarded: only the redirect chain matters here.
func resolveShareURL(client *http.Client, rawURL string, hostAllowed func(string) bool) (string, error) {
	rawURL = strings.TrimSpace(rawURL)
	parsed, err := url.Parse(rawURL)
	if err != nil {
		return "", fmt.Errorf("could not parse share URL: %w", err)
	}
	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return "", fmt.Errorf("share URL must be http(s): %q", rawURL)
	}
	if parsed.Host == "" || !hostAllowed(parsed.Hostname()) {
		return "", fmt.Errorf("unsupported share URL host: %q", parsed.Hostname())
	}

	response, err := client.Get(parsed.String())
	if err != nil {
		return "", err
	}
	defer response.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(response.Body, 1<<16))

	finalURL := response.Request.URL.String()
	if finalURL == "" {
		return "", errors.New("could not determine the final share URL")
	}
	return finalURL, nil
}

// ResolveShareURL implements [v1connect.RakerServerHandler].
func (server *RakerServer) ResolveShareURL(ctx context.Context, request *v1.ResolveShareURLRequest) (*v1.ResolveShareURLResponse, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	client := shared.NewClient([]string{})
	client.Timeout = 15 * time.Second
	client.CheckRedirect = shareRedirectPolicy

	finalURL, err := resolveShareURL(client, request.Url, shareHostAllowed)
	if err != nil {
		log.Error(err, "username", user.Username)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return &v1.ResolveShareURLResponse{Url: finalURL}, nil
}
