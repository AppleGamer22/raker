package handlers

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// newRedirectChainServer spins up an httptest server that redirects
// /hop?remaining=N to /hop?remaining=N-1 N times before landing on /final.
func newRedirectChainServer(t *testing.T) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/final" {
			fmt.Fprint(w, "ok")
			return
		}
		remaining, err := strconv.Atoi(r.URL.Query().Get("remaining"))
		if err != nil {
			http.Error(w, "bad remaining", http.StatusBadRequest)
			return
		}
		if remaining <= 0 {
			http.Redirect(w, r, "/final", http.StatusFound)
			return
		}
		http.Redirect(w, r, fmt.Sprintf("/hop?remaining=%d", remaining-1), http.StatusFound)
	}))
	t.Cleanup(server.Close)
	return server
}

func newShareResolveClient() *http.Client {
	return &http.Client{CheckRedirect: shareRedirectPolicy}
}

func allowAllHosts(string) bool {
	return true
}

func TestResolveShareURLFollowsRedirectChain(t *testing.T) {
	server := newRedirectChainServer(t)
	client := newShareResolveClient()

	finalURL, err := resolveShareURL(client, server.URL+"/hop?remaining=2", allowAllHosts)

	require.NoError(t, err)
	assert.Equal(t, server.URL+"/final", finalURL)
}

func TestResolveShareURLWithoutRedirect(t *testing.T) {
	server := newRedirectChainServer(t)
	client := newShareResolveClient()

	finalURL, err := resolveShareURL(client, server.URL+"/final", allowAllHosts)

	require.NoError(t, err)
	assert.Equal(t, server.URL+"/final", finalURL)
}

func TestResolveShareURLStopsAtRedirectCap(t *testing.T) {
	server := newRedirectChainServer(t)
	client := newShareResolveClient()

	_, err := resolveShareURL(client, server.URL+"/hop?remaining=10", allowAllHosts)

	require.Error(t, err)
	assert.ErrorContains(t, err, "5 redirects")
}

func TestResolveShareURLRefusesNonHTTPRedirect(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Add("Location", "ftp://example.com/file")
		w.WriteHeader(http.StatusFound)
	}))
	t.Cleanup(server.Close)
	client := newShareResolveClient()

	_, err := resolveShareURL(client, server.URL+"/hop", allowAllHosts)

	require.Error(t, err)
	assert.ErrorContains(t, err, "ftp")
}

func TestStripShareTrackingParams(t *testing.T) {
	for rawQuery, expected := range map[string]string{
		"":                                       "",
		"keep=1":                                 "keep=1",
		"igsh=abc":                               "",
		"igsh=abc&igshid=x":                      "",
		"keep=1&igsh=abc&utm_source=share_sheet": "keep=1",
		"utm_campaign=x&keep=1":                  "keep=1",
		"IGSH=abc&Keep=1&UTM_SOURCE=x":           "Keep=1",
		"ig%73h=abc&keep=1":                      "keep=1",
		"a=1&utm_source=x&b=2&igsh=y&c=3":        "a=1&b=2&c=3",
		"sid=1&keep=1":                           "sid=1&keep=1",
		"video_id=123&is_from_webapp=1":          "video_id=123",
		"keep=1&share_link_id=abc&keep=2":        "keep=1&keep=2",
	} {
		assert.Equal(t, expected, stripShareTrackingParams(rawQuery), rawQuery)
	}
}

func TestResolveShareURLStripsTrackingParams(t *testing.T) {
	var received []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		received = append(received, r.URL.RawQuery)
		if r.URL.Path != "/final" {
			// A Location header set by the platform is followed verbatim:
			// only the first and last URLs of the chain are cleaned.
			http.Redirect(w, r, "/final?keep=1&igsh=from-redirect", http.StatusFound)
		}
	}))
	t.Cleanup(server.Close)
	client := newShareResolveClient()

	rawURL := server.URL + "/hop?keep=1&igsh=ARCTIC&utm_source=share_sheet"
	finalURL, err := resolveShareURL(client, rawURL, allowAllHosts)

	require.NoError(t, err)
	// the initial request loses its tracking parameters...
	assert.Equal(t, []string{"keep=1", "keep=1&igsh=from-redirect"}, received)
	// ...and the returned URL loses the ones the platform added on the way.
	assert.Equal(t, server.URL+"/final?keep=1", finalURL)
}

func TestResolveShareURLValidatesInput(t *testing.T) {
	client := newShareResolveClient()

	for _, rawURL := range []string{
		"ftp://vt.tiktok.com/ZSxxx",
		"javascript:alert(1)",
		"https://example.com/@user/video/123",
		"https://127.0.0.1/hop",
		"https://",
		"   ",
	} {
		finalURL, err := resolveShareURL(client, rawURL, shareHostAllowed)
		assert.Error(t, err, rawURL)
		assert.Empty(t, finalURL, rawURL)
	}
}

func TestShareHostAllowed(t *testing.T) {
	for _, host := range []string{
		"vt.tiktok.com",
		"vm.tiktok.com",
		"www.instagram.com",
		"instagr.am",
		"vs.co",
		"t.snapchat.com",
	} {
		assert.True(t, shareHostAllowed(host), host)
	}

	for _, host := range []string{
		"example.com",
		"evil.tiktok.com.evil.com",
		"127.0.0.1",
		"192.168.1.10",
		"",
	} {
		assert.False(t, shareHostAllowed(host), host)
	}
}
