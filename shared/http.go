package shared

import (
	"bytes"
	"compress/flate"
	"compress/gzip"
	"compress/zlib"
	"context"
	"crypto/tls"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"slices"
	"strings"
	"time"

	"github.com/andybalholm/brotli"
	utls "github.com/refraction-networking/utls"
)

type utlsConn struct {
	*utls.UConn
}

func (c *utlsConn) ConnectionState() tls.ConnectionState {
	uState := c.UConn.ConnectionState()
	return tls.ConnectionState{
		Version:                     uState.Version,
		HandshakeComplete:           uState.HandshakeComplete,
		DidResume:                   uState.DidResume,
		CipherSuite:                 uState.CipherSuite,
		NegotiatedProtocol:          uState.NegotiatedProtocol,
		ServerName:                  uState.ServerName,
		PeerCertificates:            uState.PeerCertificates,
		VerifiedChains:              uState.VerifiedChains,
		SignedCertificateTimestamps: uState.SignedCertificateTimestamps,
		OCSPResponse:                uState.OCSPResponse,
		TLSUnique:                   uState.TLSUnique,
	}
}

// BrowserHeaderRoundTripper injects browser-like headers into all requests
type BrowserHeaderRoundTripper struct {
	transport http.RoundTripper
	// browserEncoding enables "Accept-Encoding: gzip, deflate, br" negotiation
	// with transparent response decompression. Some hosts (e.g. Snapchat) refuse
	// requests that only advertise gzip.
	browserEncoding bool
}

func NewBrowserHeaderRoundTripper(transport http.RoundTripper) *BrowserHeaderRoundTripper {
	if transport == nil {
		transport = http.DefaultTransport
	}
	return &BrowserHeaderRoundTripper{transport: transport}
}

// NewBrowserEncodingRoundTripper behaves like NewBrowserHeaderRoundTripper, but
// additionally negotiates browser-like response compression and decompresses it.
func NewBrowserEncodingRoundTripper(transport http.RoundTripper) *BrowserHeaderRoundTripper {
	roundTripper := NewBrowserHeaderRoundTripper(transport)
	roundTripper.browserEncoding = true
	return roundTripper
}

// decompressedBody wraps a compressed response body with a decompressing reader,
// closing both the decompressor (if applicable) and the underlying body.
type decompressedBody struct {
	body   io.ReadCloser
	reader io.Reader
}

func (d *decompressedBody) Read(p []byte) (int, error) {
	return d.reader.Read(p)
}

func (d *decompressedBody) Close() error {
	if closer, ok := d.reader.(io.Closer); ok {
		_ = closer.Close()
	}
	return d.body.Close()
}

// decompressResponseBody transparently decompresses gzip, brotli and deflate
// response bodies. Setting Accept-Encoding manually disables net/http's
// automatic decompression, so responses would otherwise arrive compressed.
func decompressResponseBody(resp *http.Response) {
	if resp.Body == nil {
		return
	}
	switch resp.StatusCode {
	case http.StatusNoContent, http.StatusNotModified:
		return
	}

	var reader io.Reader
	switch strings.ToLower(resp.Header.Get("Content-Encoding")) {
	case "gzip":
		gzipReader, err := gzip.NewReader(resp.Body)
		if err != nil {
			return
		}
		reader = gzipReader
	case "br":
		reader = brotli.NewReader(resp.Body)
	case "deflate":
		body, err := io.ReadAll(resp.Body)
		_ = resp.Body.Close()
		if err != nil {
			resp.Body = http.NoBody
			return
		}
		zlibReader, err := zlib.NewReader(bytes.NewReader(body))
		if err != nil {
			// some servers send raw deflate without the zlib wrapper
			flateReader := flate.NewReader(bytes.NewReader(body))
			resp.Body = &decompressedBody{body: http.NoBody, reader: flateReader}
			resp.Uncompressed = true
			resp.Header.Del("Content-Encoding")
			resp.Header.Del("Content-Length")
			return
		}
		resp.Body = &decompressedBody{body: http.NoBody, reader: zlibReader}
		resp.Uncompressed = true
		resp.Header.Del("Content-Encoding")
		resp.Header.Del("Content-Length")
		return
	default:
		return
	}

	resp.Body = &decompressedBody{body: resp.Body, reader: reader}
	resp.Uncompressed = true
	resp.Header.Del("Content-Encoding")
	resp.Header.Del("Content-Length")
}

// RoundTrip implements the http.RoundTripper interface by injecting browser headers
func (b *BrowserHeaderRoundTripper) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	// Inject headers only if not already present (allows per-request override)
	if req.Header.Get("User-Agent") == "" {
		req.Header.Set("User-Agent", UserAgent)
	}
	if req.Header.Get("Accept") == "" {
		req.Header.Set("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8")
	}
	if req.Header.Get("Accept-Language") == "" {
		req.Header.Set("Accept-Language", "en-GB,en;q=0.9")
	}
	if b.browserEncoding && req.Header.Get("Accept-Encoding") == "" {
		req.Header.Set("Accept-Encoding", "gzip, deflate, br")
	}
	if req.Header.Get("Sec-Fetch-Mode") == "" {
		req.Header.Set("Sec-Fetch-Mode", "navigate")
	}
	if req.Header.Get("Sec-Fetch-Site") == "" {
		req.Header.Set("Sec-Fetch-Site", "none")
	}
	if req.Header.Get("Sec-Fetch-Dest") == "" {
		req.Header.Set("Sec-Fetch-Dest", "document")
	}
	if req.Header.Get("sec-ch-ua") == "" {
		req.Header.Set("sec-ch-ua", `"Google Chrome";v="153", "Not.A/Brand";v="8", "Chromium";v="153"`)
	}
	if req.Header.Get("sec-ch-ua-mobile") == "" {
		req.Header.Set("sec-ch-ua-mobile", "?0")
	}
	if req.Header.Get("sec-ch-ua-platform") == "" {
		req.Header.Set("sec-ch-ua-platform", `"Linux"`)
	}
	if req.Header.Get("Upgrade-Insecure-Requests") == "" {
		req.Header.Set("Upgrade-Insecure-Requests", "1")
	}

	tr := b.transport
	if tr == nil {
		tr = http.DefaultTransport
	}
	resp, err := tr.RoundTrip(req)
	if err != nil {
		return resp, err
	}
	if b.browserEncoding {
		decompressResponseBody(resp)
	}
	return resp, nil
}

func NewClient(nextProtos []string) *http.Client {
	jar, _ := cookiejar.New(nil)
	return newClient(jar, nextProtos, false)
}

// NewClientWithBrowserEncoding returns a client that advertises
// "Accept-Encoding: gzip, deflate, br" like a real browser and transparently
// decompresses the responses. Some hosts (e.g. Snapchat) refuse requests that
// only advertise gzip.
func NewClientWithBrowserEncoding(nextProtos []string) *http.Client {
	jar, _ := cookiejar.New(nil)
	return newClient(jar, nextProtos, true)
}

func NewClientWithJar(jar *cookiejar.Jar, nextProtos []string) *http.Client {
	return newClient(jar, nextProtos, false)
}

func newClient(jar *cookiejar.Jar, nextProtos []string, browserEncoding bool) *http.Client {
	if len(nextProtos) == 0 {
		nextProtos = []string{"h2", "http/1.1"}
	}

	hasHTTP2 := slices.Contains(nextProtos, "h2")
	hasHTTP1 := slices.Contains(nextProtos, "http/1.1")

	protocols := new(http.Protocols)
	protocols.SetHTTP1(hasHTTP1)
	protocols.SetHTTP2(hasHTTP2)

	dialer := &net.Dialer{
		Timeout:   30 * time.Second,
		KeepAlive: 30 * time.Second,
	}

	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           dialer.DialContext,
		Protocols:             protocols,
		ForceAttemptHTTP2:     hasHTTP2,
		MaxIdleConns:          100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		DialTLSContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, _, err := net.SplitHostPort(addr)
			if err != nil {
				host = addr
			}

			rawConn, err := dialer.DialContext(ctx, network, addr)
			if err != nil {
				return nil, err
			}

			config := &utls.Config{
				ServerName: host,
				NextProtos: nextProtos,
			}

			spec, err := utls.UTLSIdToSpec(utls.HelloChrome_Auto)
			if err != nil {
				_ = rawConn.Close()
				return nil, err
			}

			for _, ext := range spec.Extensions {
				if alpn, ok := ext.(*utls.ALPNExtension); ok {
					alpn.AlpnProtocols = nextProtos
				}
			}

			uConn := utls.UClient(rawConn, config, utls.HelloCustom)
			if err := uConn.ApplyPreset(&spec); err != nil {
				_ = rawConn.Close()
				return nil, err
			}

			if err := uConn.HandshakeContext(ctx); err != nil {
				_ = rawConn.Close()
				return nil, err
			}

			return &utlsConn{UConn: uConn}, nil
		},
	}

	roundTripper := NewBrowserHeaderRoundTripper(transport)
	roundTripper.browserEncoding = browserEncoding
	return &http.Client{
		Jar:       jar,
		Timeout:   30 * time.Second,
		Transport: roundTripper,
	}
}
