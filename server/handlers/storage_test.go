package handlers

import (
	"bytes"
	"context"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"connectrpc.com/connect"
	"github.com/AppleGamer22/raker/server/authenticator"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/DATA-DOG/go-sqlmock"
	webp "github.com/HugoSmits86/nativewebp"
	"github.com/google/uuid"
	"github.com/lib/pq"
	"github.com/stretchr/testify/assert"
)

// --- test fixtures & helpers -------------------------------------------------

// capturedRequest records what a test media server received.
type capturedRequest struct {
	mu      sync.Mutex
	count   int
	headers http.Header
}

func (c *capturedRequest) record(r *http.Request) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.count++
	c.headers = r.Header.Clone()
}

func (c *capturedRequest) snapshot() (int, http.Header) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.count, c.headers
}

// newMediaServer serves body with the given Content-Type on every request.
func newMediaServer(t *testing.T, body []byte, contentType string, captured *capturedRequest) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if captured != nil {
			captured.record(r)
		}
		if contentType != "" {
			w.Header().Set("Content-Type", contentType)
		}
		_, _ = w.Write(body)
	}))
	t.Cleanup(server.Close)
	return server
}

// newFailingMediaServer answers every request with the given HTTP status.
func newFailingMediaServer(t *testing.T, status int, captured *capturedRequest) *httptest.Server {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if captured != nil {
			captured.record(r)
		}
		http.Error(w, http.StatusText(status), status)
	}))
	t.Cleanup(server.Close)
	return server
}

// newClosedServerURL returns a URL that refuses connections (its server is already stopped).
func newClosedServerURL(t *testing.T) string {
	t.Helper()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	url := server.URL
	server.Close()
	return url
}

func newStorageHandlerForTest(t *testing.T, root string, directories bool) *storageHandler {
	t.Helper()
	return &storageHandler{
		root:        root,
		directories: directories,
		fileServer:  http.FileServer(http.Dir(root)),
	}
}

var userColumns = []string{
	"username",
	"password_hash",
	"instagram_session_id",
	"instagram_user_id",
	"network",
	"categories",
	"tiktok_session_id",
	"tiktok_session_id_guard",
	"threads_session_id",
	"threads_user_id",
	"id",
}

func newUserRows(username string) *sqlmock.Rows {
	categoriesVal, _ := pq.Array([]string{}).Value()
	return sqlmock.NewRows(userColumns).AddRow(
		username,
		"hash",
		"",
		"",
		"instagram",
		categoriesVal,
		"",
		"",
		"",
		"",
		uuid.NewString(),
	)
}

// newServingStorageServer builds a RakerServer able to authenticate JWT cookies
// (via sqlmock) and a storageHandler bound to it, for ServeHTTP tests.
func newServingStorageServer(t *testing.T, root string, directories bool) (*RakerServer, sqlmock.Sqlmock, *storageHandler) {
	t.Helper()
	sqlDB, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock.New: %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	server := &RakerServer{
		DBConnection:  sqlDB,
		DBClient:      db.New(sqlDB),
		Authenticator: authenticator.New("test-secret"),
	}
	handler := &storageHandler{
		root:        root,
		directories: directories,
		fileServer:  http.FileServer(http.Dir(root)),
		server:      server,
	}
	server.storageHandler = handler
	return server, mock, handler
}

func jwtCookie(t *testing.T, server *RakerServer, username string) *http.Cookie {
	t.Helper()
	token, _, err := server.Authenticator.Sign(username)
	if err != nil {
		t.Fatalf("sign jwt: %v", err)
	}
	return &http.Cookie{Name: "jwt", Value: token}
}

func writeTestFileBytes(t *testing.T, root, username string, postType db.PostType, owner, fileName string, content []byte) {
	t.Helper()
	fullPath := filepath.Join(root, username, string(postType), owner, fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", fullPath, err)
	}
	if err := os.WriteFile(fullPath, content, 0o644); err != nil {
		t.Fatalf("write %s: %v", fullPath, err)
	}
}

func readStorageFile(t *testing.T, root, username string, postType db.PostType, owner, fileName string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, username, string(postType), owner, fileName))
	if err != nil {
		t.Fatalf("read %s: %v", fileName, err)
	}
	return data
}

func newJPEGBytes(t *testing.T, width, height int, fill color.Color) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(img, img.Bounds(), &image.Uniform{C: fill}, image.Point{}, draw.Src)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 100}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return buf.Bytes()
}

// newTwoToneJPEGBytes builds a JPEG whose left half is leftColor and right half is rightColor.
func newTwoToneJPEGBytes(t *testing.T, width, height int, leftColor, rightColor color.Color) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	half := width / 2
	for y := 0; y < height; y++ {
		for x := 0; x < width; x++ {
			if x < half {
				img.Set(x, y, leftColor)
			} else {
				img.Set(x, y, rightColor)
			}
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 100}); err != nil {
		t.Fatalf("encode jpeg: %v", err)
	}
	return buf.Bytes()
}

func newWebPBytes(t *testing.T, width, height int, fill color.Color) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	draw.Draw(img, img.Bounds(), &image.Uniform{C: fill}, image.Point{}, draw.Src)
	var buf bytes.Buffer
	if err := webp.Encode(&buf, img, &webp.Options{}); err != nil {
		t.Fatalf("encode webp: %v", err)
	}
	return buf.Bytes()
}

func decodeTestImage(t *testing.T, data []byte) image.Image {
	t.Helper()
	img, _, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("decode image: %v", err)
	}
	return img
}

// channelDiffWithin reports whether every RGBA channel of a and b differs by at most tolerance (16-bit units).
func channelDiffWithin(a, b color.Color, tolerance uint32) bool {
	ar, ag, ab, aa := a.RGBA()
	br, bg, bb, ba := b.RGBA()
	diff := func(x, y uint32) uint32 {
		if x > y {
			return x - y
		}
		return y - x
	}
	return diff(ar, br) <= tolerance &&
		diff(ag, bg) <= tolerance &&
		diff(ab, bb) <= tolerance &&
		diff(aa, ba) <= tolerance
}

const pixelTolerance = 8 * 257 // ~8 levels per 8-bit channel

func regionWithin(img image.Image, rect image.Rectangle, want color.Color, tolerance uint32) bool {
	for y := rect.Min.Y; y < rect.Max.Y; y++ {
		for x := rect.Min.X; x < rect.Max.X; x++ {
			if !channelDiffWithin(img.At(x, y), want, tolerance) {
				return false
			}
		}
	}
	return true
}

func countNear(img image.Image, want color.Color, tolerance uint32) int {
	bounds := img.Bounds()
	count := 0
	for y := bounds.Min.Y; y < bounds.Max.Y; y++ {
		for x := bounds.Min.X; x < bounds.Max.X; x++ {
			if channelDiffWithin(img.At(x, y), want, tolerance) {
				count++
			}
		}
	}
	return count
}

// --- pure functions ----------------------------------------------------------

func TestExtensionForMediaType(t *testing.T) {
	cases := []struct {
		mediaType string
		want      string
	}{
		{"image/jpeg", ".jpg"},
		{"image/jpg", ".jpg"},
		{"image/png", ".png"},
		{"image/webp", ".webp"},
		{"image/gif", ".gif"},
		{"video/mp4", ".mp4"},
		{"video/mp2t", ".ts"},
		{"IMAGE/JPEG", ".jpg"},
		{"  image/png  ", ".png"},
		{"application/octet-stream", ""},
		{"text/plain", ""},
		{"", ""},
	}
	for _, c := range cases {
		assert.Equal(t, c.want, extensionForMediaType(c.mediaType), "media type %q", c.mediaType)
	}
}

func TestReplaceExtension(t *testing.T) {
	cases := []struct {
		fileName string
		newExt   string
		want     string
	}{
		{"photo.png", ".jpg", "photo.jpg"},
		{"photo", ".jpg", "photo.jpg"},
		{"photo.jpeg", "", "photo.jpeg"},
		{"a.b.c", ".webp", "a.b.webp"},
		// path.Ext treats a leading dot as the extension, so ".hidden" trims to "".
		{".hidden", ".jpg", ".jpg"},
	}
	for _, c := range cases {
		assert.Equal(t, c.want, replaceExtension(c.fileName, c.newExt), "file %q ext %q", c.fileName, c.newExt)
	}
}

func TestDetectResponseExtension(t *testing.T) {
	pngMagic := []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A}
	jpegMagic := []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F'}

	t.Run("ExplicitContentType", func(t *testing.T) {
		resp := &http.Response{Header: http.Header{"Content-Type": []string{"image/png"}}}
		ext, body := detectResponseExtension(resp, bytes.NewReader(pngMagic))
		assert.Equal(t, ".png", ext)
		content, err := io.ReadAll(body)
		assert.NoError(t, err)
		assert.Equal(t, pngMagic, content)
	})

	t.Run("ContentTypeWithParameters", func(t *testing.T) {
		resp := &http.Response{Header: http.Header{"Content-Type": []string{"image/jpeg; foo=bar"}}}
		ext, _ := detectResponseExtension(resp, bytes.NewReader(jpegMagic))
		assert.Equal(t, ".jpg", ext)
	})

	t.Run("SniffWhenOctetStream", func(t *testing.T) {
		resp := &http.Response{Header: http.Header{"Content-Type": []string{"application/octet-stream"}}}
		ext, body := detectResponseExtension(resp, bytes.NewReader(pngMagic))
		assert.Equal(t, ".png", ext)
		content, err := io.ReadAll(body)
		assert.NoError(t, err)
		assert.Equal(t, pngMagic, content)
	})

	t.Run("SniffWhenMissing", func(t *testing.T) {
		resp := &http.Response{Header: http.Header{}}
		ext, _ := detectResponseExtension(resp, bytes.NewReader(jpegMagic))
		assert.Equal(t, ".jpg", ext)
	})

	t.Run("SniffWhenMalformedContentType", func(t *testing.T) {
		resp := &http.Response{Header: http.Header{"Content-Type": []string{"not a media type"}}}
		ext, _ := detectResponseExtension(resp, bytes.NewReader(jpegMagic))
		assert.Equal(t, ".jpg", ext)
	})

	t.Run("UnknownSniffYieldsEmptyExtension", func(t *testing.T) {
		resp := &http.Response{Header: http.Header{}}
		ext, _ := detectResponseExtension(resp, strings.NewReader("hello plain text"))
		assert.Equal(t, "", ext)
	})

	t.Run("BodyReassembledAfterSniff", func(t *testing.T) {
		resp := &http.Response{Header: http.Header{"Content-Type": []string{"video/mp4"}}}
		media := bytes.Repeat([]byte{0xAB}, 600) // longer than the 512-byte sniff window
		ext, body := detectResponseExtension(resp, bytes.NewReader(media))
		assert.Equal(t, ".mp4", ext)
		content, err := io.ReadAll(body)
		assert.NoError(t, err)
		assert.Equal(t, media, content)
	})
}

func TestImageFileTypeRegexp(t *testing.T) {
	matches := []string{"pic.jpg", "pic.jpeg", "pic.webp", "dir/pic.jpg"}
	for _, fileName := range matches {
		assert.True(t, imageFileTypeRegexp.MatchString(fileName), "expected match: %s", fileName)
	}

	nonMatches := []string{"pic.png", "pic.mp4", "pic.gif", "photo.jpg.txt", "mywebp", "jpg", "pic.jpgx", "pic.webpx", "pic"}
	for _, fileName := range nonMatches {
		assert.False(t, imageFileTypeRegexp.MatchString(fileName), "expected no match: %s", fileName)
	}
}

// --- storageHandler.Save -----------------------------------------------------

func TestStorageHandler_Save(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("SavesMediaWithContentType", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		media := newJPEGBytes(t, 8, 8, color.RGBA{100, 150, 200, 255})
		ts := newMediaServer(t, media, "image/jpeg", nil)

		fileName, err := handler.Save(user, db.PostTypeInstagram, "own", "pic", ts.URL+"/media/pic.jpg", nil)
		assert.NoError(t, err)
		assert.Equal(t, "pic.jpg", fileName)
		assert.Equal(t, media, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
	})

	t.Run("CorrectsMissingExtension", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		media := newJPEGBytes(t, 8, 8, color.RGBA{100, 150, 200, 255})
		ts := newMediaServer(t, media, "image/jpeg", nil)

		fileName, err := handler.Save(user, db.PostTypeInstagram, "own", "pic", ts.URL, nil)
		assert.NoError(t, err)
		assert.Equal(t, "pic.jpg", fileName)
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "pic"))
	})

	t.Run("CorrectsWrongExtension", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		media := newJPEGBytes(t, 8, 8, color.RGBA{100, 150, 200, 255})
		ts := newMediaServer(t, media, "image/jpeg", nil)

		fileName, err := handler.Save(user, db.PostTypeInstagram, "own", "pic.png", ts.URL, nil)
		assert.NoError(t, err)
		assert.Equal(t, "pic.jpg", fileName)
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "pic.png"))
	})

	t.Run("SavesWithSniffedExtension", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		pngMagic := []byte{0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00}
		ts := newMediaServer(t, pngMagic, "application/octet-stream", nil)

		fileName, err := handler.Save(user, db.PostTypeInstagram, "own", "file", ts.URL, nil)
		assert.NoError(t, err)
		assert.Equal(t, "file.png", fileName)
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "file.png"))
	})

	t.Run("ExistingFileShortCircuitsWithoutRequest", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", "original")
		captured := &capturedRequest{}
		ts := newMediaServer(t, []byte("new bytes"), "image/jpeg", captured)

		fileName, err := handler.Save(user, db.PostTypeInstagram, "own", "pic.jpg", ts.URL, nil)
		assert.NoError(t, err)
		assert.Equal(t, "pic.jpg", fileName)
		count, _ := captured.snapshot()
		assert.Equal(t, 0, count, "no HTTP request expected for existing file")
		assert.Equal(t, "original", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg")))
	})

	t.Run("VscoMP2TSkipsConversionWhenMP4Exists", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeVsco, "own", "vid.mp4", "existing-mp4")
		ts := newMediaServer(t, []byte("mpegts-bytes"), "video/MP2T", nil)

		fileName, err := handler.Save(user, db.PostTypeVsco, "own", "vid.ts", ts.URL, nil)
		assert.NoError(t, err)
		assert.Equal(t, "vid.mp4", fileName)
		assert.False(t, fileExists(root, "alice", db.PostTypeVsco, "own", "vid.ts"))
		assert.Equal(t, "existing-mp4", string(readStorageFile(t, root, "alice", db.PostTypeVsco, "own", "vid.mp4")))
	})

	t.Run("HTTPErrorStatusFailsWithoutWriting", func(t *testing.T) {
		for _, status := range []int{http.StatusNotFound, http.StatusInternalServerError} {
			root := t.TempDir()
			handler := newStorageHandlerForTest(t, root, false)
			ts := newFailingMediaServer(t, status, nil)

			_, err := handler.Save(user, db.PostTypeInstagram, "own", "pic.jpg", ts.URL, nil)
			assert.Error(t, err, "status %d", status)
			assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
		}
	})

	t.Run("UnreachableURLFails", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		url := newClosedServerURL(t)

		_, err := handler.Save(user, db.PostTypeInstagram, "own", "pic.jpg", url, nil)
		assert.Error(t, err)
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
	})

	t.Run("TikTokRequestHeaders", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		captured := &capturedRequest{}
		ts := newMediaServer(t, []byte("video-bytes"), "video/mp4", captured)

		cookies := []*http.Cookie{{Name: "sid", Value: "abc"}}
		_, err := handler.Save(user, db.PostTypeTiktok, "own", "clip", ts.URL, cookies)
		assert.NoError(t, err)

		_, headers := captured.snapshot()
		assert.Equal(t, "bytes=0-", headers.Get("Range"))
		assert.Equal(t, "https://www.tiktok.com/", headers.Get("referer"))
		assert.Contains(t, headers.Get("Cookie"), "sid=abc")
	})

	t.Run("VscoRefererHeader", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		captured := &capturedRequest{}
		media := newJPEGBytes(t, 4, 4, color.RGBA{10, 20, 30, 255})
		ts := newMediaServer(t, media, "image/jpeg", captured)

		_, err := handler.Save(user, db.PostTypeVsco, "own", "pic", ts.URL, nil)
		assert.NoError(t, err)

		_, headers := captured.snapshot()
		assert.Equal(t, "https://vsco.co/", headers.Get("referer"))
	})
}

// --- storageHandler.SaveBundle ----------------------------------------------

func TestStorageHandler_SaveBundle(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("UnequalLengthsError", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		_, err := handler.SaveBundle(user, db.PostTypeInstagram, "own", []string{"a.jpg"}, []string{}, nil)
		assert.EqualError(t, err, "unequal length URLs & file names slices")
	})

	t.Run("SavesAllFiles", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		media := newJPEGBytes(t, 4, 4, color.RGBA{1, 2, 3, 255})
		ts := newMediaServer(t, media, "image/jpeg", nil)

		fileNames, err := handler.SaveBundle(
			user,
			db.PostTypeInstagram,
			"own",
			[]string{"p1", "p2"},
			[]string{ts.URL + "/1", ts.URL + "/2"},
			nil,
		)
		assert.NoError(t, err)
		assert.Equal(t, []string{"p1.jpg", "p2.jpg"}, fileNames)
		assert.Equal(t, media, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg"))
		assert.Equal(t, media, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "p2.jpg"))
	})

	t.Run("PartialFailureReturnsOnlySuccessful", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		media := newJPEGBytes(t, 4, 4, color.RGBA{1, 2, 3, 255})
		ts := newMediaServer(t, media, "image/jpeg", nil)
		deadURL := newClosedServerURL(t)

		fileNames, err := handler.SaveBundle(
			user,
			db.PostTypeInstagram,
			"own",
			[]string{"good", "bad"},
			[]string{ts.URL, deadURL},
			nil,
		)
		assert.Error(t, err)
		assert.Equal(t, []string{"good.jpg"}, fileNames)
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "good.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "bad.jpg"))
	})
}

// --- storageHandler.Delete ---------------------------------------------------

func TestStorageHandler_Delete(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("RemovesFile", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data")

		assert.NoError(t, handler.Delete(user, db.PostTypeInstagram, "own", "p1.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "p1.jpg"))
	})

	t.Run("RemovesEmptyOwnerDir", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data")

		assert.NoError(t, handler.Delete(user, db.PostTypeInstagram, "own", "p1.jpg"))
		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "own"))
	})

	t.Run("KeepsNonEmptyOwnerDir", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data1")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p2.jpg", "data2")

		assert.NoError(t, handler.Delete(user, db.PostTypeInstagram, "own", "p1.jpg"))
		assert.True(t, dirExists(root, "alice", db.PostTypeInstagram, "own"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "p2.jpg"))
	})

	t.Run("MissingFileError", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		err := handler.Delete(user, db.PostTypeInstagram, "own", "ghost.jpg")
		assert.ErrorContains(t, err, "does not exists")
	})
}

// --- storageHandler.LocationEXIF --------------------------------------------

func TestStorageHandler_LocationEXIF(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("NonJPEGReturnsZeroCoordinates", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "notes.txt", "not an image")

		lat, lon := handler.LocationEXIF(user, db.PostTypeInstagram, "own", "notes.txt")
		assert.Zero(t, lat)
		assert.Zero(t, lon)
	})

	t.Run("JPEGWithoutEXIFReturnsZeroCoordinates", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", newJPEGBytes(t, 4, 4, color.RGBA{1, 2, 3, 255}))

		lat, lon := handler.LocationEXIF(user, db.PostTypeInstagram, "own", "pic.jpg")
		assert.Zero(t, lat)
		assert.Zero(t, lon)
	})
}

// --- storageHandler.CropImage / RotateImage ----------------------------------

func TestStorageHandler_CropImage(t *testing.T) {
	user := db.User{Username: "alice"}
	left := color.RGBA{40, 40, 40, 255}
	right := color.RGBA{210, 210, 210, 255}

	t.Run("CropsJPEG", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", newTwoToneJPEGBytes(t, 8, 8, left, right))

		err := handler.CropImage(user, db.PostTypeInstagram, "own", "pic.jpg", image.Rect(4, 0, 8, 8))
		assert.NoError(t, err)

		img := decodeTestImage(t, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
		assert.Equal(t, 4, img.Bounds().Dx())
		assert.Equal(t, 8, img.Bounds().Dy())
		assert.True(t, regionWithin(img, img.Bounds(), right, pixelTolerance), "cropped image should contain only right-half pixels")
	})

	t.Run("CropsWebP", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fill := color.RGBA{17, 34, 51, 255}
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.webp", newWebPBytes(t, 8, 8, fill))

		err := handler.CropImage(user, db.PostTypeInstagram, "own", "pic.webp", image.Rect(2, 2, 6, 6))
		assert.NoError(t, err)

		img := decodeTestImage(t, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.webp"))
		assert.Equal(t, 4, img.Bounds().Dx())
		assert.Equal(t, 4, img.Bounds().Dy())
		assert.True(t, regionWithin(img, img.Bounds(), fill, pixelTolerance))
	})

	t.Run("UnsupportedFileType", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.png", "png bytes")

		err := handler.CropImage(user, db.PostTypeInstagram, "own", "pic.png", image.Rect(0, 0, 2, 2))
		assert.ErrorContains(t, err, "Unsupported file type")
	})

	t.Run("CorruptJPEGFails", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "corrupt.jpg", "this is not a jpeg")

		err := handler.CropImage(user, db.PostTypeInstagram, "own", "corrupt.jpg", image.Rect(0, 0, 2, 2))
		assert.Error(t, err)
	})

	t.Run("CropOutsideBoundsLeavesFileUnchanged", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		original := newJPEGBytes(t, 8, 8, color.RGBA{90, 90, 90, 255})
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", original)

		err := handler.CropImage(user, db.PostTypeInstagram, "own", "pic.jpg", image.Rect(4, 0, 12, 8))
		assert.ErrorContains(t, err, "outside image bounds")
		assert.Equal(t, original, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
	})
}

func TestStorageHandler_RotateImage(t *testing.T) {
	user := db.User{Username: "alice"}
	left := color.RGBA{40, 40, 40, 255}
	right := color.RGBA{210, 210, 210, 255}

	t.Run("RotatesJPEGQuarterTurn", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", newTwoToneJPEGBytes(t, 8, 4, left, right))

		err := handler.RotateImage(user, db.PostTypeInstagram, "own", "pic.jpg", 90)
		assert.NoError(t, err)

		img := decodeTestImage(t, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
		assert.Equal(t, 4, img.Bounds().Dx(), "width and height should swap")
		assert.Equal(t, 8, img.Bounds().Dy(), "width and height should swap")
		assert.Equal(t, 32, countNear(img, left, pixelTolerance)+countNear(img, right, pixelTolerance), "all pixels should be one of the two source colors")
		assert.Positive(t, countNear(img, left, pixelTolerance))
		assert.Positive(t, countNear(img, right, pixelTolerance))
	})
}

// --- storageHandler.DuplicateFile --------------------------------------------

func TestStorageHandler_DuplicateFile(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("DuplicatesFile", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", "original-bytes")

		duplicateName, err := handler.DuplicateFile(user, db.PostTypeInstagram, "own", "pic.jpg")
		assert.NoError(t, err)
		assert.NotEqual(t, "pic.jpg", duplicateName)
		assert.True(t, strings.HasSuffix(duplicateName, "pic.jpg"), "duplicate name %q should keep the original suffix", duplicateName)
		assert.Equal(t, len(uuid.NewString())+len("pic.jpg"), len(duplicateName))

		assert.Equal(t, "original-bytes", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", duplicateName)))
		assert.Equal(t, "original-bytes", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg")))
	})

	t.Run("MissingSourceError", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		_, err := handler.DuplicateFile(user, db.PostTypeInstagram, "own", "ghost.jpg")
		assert.ErrorContains(t, err, "failed to open source file")
	})
}

// --- owner directory management ----------------------------------------------

func TestStorageHandler_OwnerDirExists(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("MissingOwnerDir", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		exists, err := handler.OwnerDirExists(user, db.PostTypeInstagram, "own")
		assert.NoError(t, err)
		assert.False(t, exists)
	})

	t.Run("ExistingOwnerDir", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data")

		exists, err := handler.OwnerDirExists(user, db.PostTypeInstagram, "own")
		assert.NoError(t, err)
		assert.True(t, exists)
	})

	t.Run("BlockedByFileReturnsError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		// A file where the user directory should be makes os.Stat fail with ENOTDIR.
		if err := os.WriteFile(filepath.Join(root, "alice"), []byte("not a dir"), 0o644); err != nil {
			t.Fatalf("write blocking file: %v", err)
		}

		_, err := handler.OwnerDirExists(user, db.PostTypeInstagram, "own")
		assert.Error(t, err)
	})
}

func TestStorageHandler_RenameOwnerDir(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("RenamesOwnerDir", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1.jpg", "data")

		assert.NoError(t, handler.RenameOwnerDir(user, db.PostTypeInstagram, "old_owner", "new_owner"))
		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "old_owner"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "p1.jpg"))
	})

	t.Run("MissingOldDirIsNoOp", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)

		assert.NoError(t, handler.RenameOwnerDir(user, db.PostTypeInstagram, "old_owner", "new_owner"))
		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "new_owner"))
	})

	t.Run("DestinationExistsError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1.jpg", "old")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "p0.jpg", "existing")

		err := handler.RenameOwnerDir(user, db.PostTypeInstagram, "old_owner", "new_owner")
		assert.ErrorContains(t, err, "already exists")
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "p1.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "p0.jpg"))
	})
}

func TestStorageHandler_MoveFiles(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("MovesAllFiles", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "a.jpg", "a-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "b.jpg", "b-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "c.jpg", "c-data")

		moved, err := handler.MoveFiles(user, db.PostTypeInstagram, "old_owner", "new_owner", []string{"a.jpg", "b.jpg", "c.jpg"})
		assert.NoError(t, err)
		assert.Equal(t, []string{"a.jpg", "b.jpg", "c.jpg"}, moved)

		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "a.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "b.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "c.jpg"))
		assert.Equal(t, "a-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "a.jpg")))
		assert.Equal(t, "b-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "b.jpg")))
		assert.Equal(t, "c-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "c.jpg")))
	})

	t.Run("MissingFileRollsBackMovedFiles", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "a.jpg", "a-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "b.jpg", "b-data")

		_, err := handler.MoveFiles(user, db.PostTypeInstagram, "old_owner", "new_owner", []string{"a.jpg", "b.jpg", "ghost.jpg"})
		assert.ErrorContains(t, err, "does not exist")

		// Both successfully moved files must be back at the old owner.
		assert.Equal(t, "a-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "a.jpg")))
		assert.Equal(t, "b-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "b.jpg")))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "a.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "b.jpg"))
	})

	t.Run("DestinationCollisionRollsBackPreviouslyMovedFiles", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "a.jpg", "a-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "b.jpg", "b-data")
		// b.jpg already exists at the destination.
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "b.jpg", "existing-b")

		_, err := handler.MoveFiles(user, db.PostTypeInstagram, "old_owner", "new_owner", []string{"a.jpg", "b.jpg"})
		assert.ErrorContains(t, err, "already exists")

		// a.jpg was moved first, then rolled back after b.jpg collided.
		assert.Equal(t, "a-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "a.jpg")))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "a.jpg"))
		assert.Equal(t, "existing-b", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "b.jpg")))
		assert.Equal(t, "b-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "b.jpg")))
	})
}

func TestStorageHandler_RollbackMovedFiles(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("MovesFilesBackInReverseOrder", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "a.jpg", "a-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "b.jpg", "b-data")

		assert.NoError(t, handler.RollbackMovedFiles(user, db.PostTypeInstagram, "old_owner", "new_owner", []string{"a.jpg", "b.jpg"}))

		assert.Equal(t, "a-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "a.jpg")))
		assert.Equal(t, "b-data", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "b.jpg")))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "a.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "b.jpg"))
	})
}

func TestStorageHandler_RemoveEmptyOwnerDir(t *testing.T) {
	user := db.User{Username: "alice"}

	t.Run("RemovesEmptyOwnerDir", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		if err := os.MkdirAll(filepath.Join(root, "alice", string(db.PostTypeInstagram), "own"), 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}

		assert.NoError(t, handler.RemoveEmptyOwnerDir(user, db.PostTypeInstagram, "own"))
		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "own"))
	})

	t.Run("KeepsNonEmptyOwnerDir", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data")

		assert.NoError(t, handler.RemoveEmptyOwnerDir(user, db.PostTypeInstagram, "own"))
		assert.True(t, dirExists(root, "alice", db.PostTypeInstagram, "own"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "p1.jpg"))
	})

	t.Run("MissingOwnerDirIsNoOp", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		assert.NoError(t, handler.RemoveEmptyOwnerDir(user, db.PostTypeInstagram, "own"))
	})
}

// --- storageHandler.ServeHTTP -------------------------------------------------

func TestStorageHandler_ServeHTTP(t *testing.T) {
	const fileContent = "jpeg-bytes"

	prepare := func(t *testing.T, directories bool) (*RakerServer, sqlmock.Sqlmock, *storageHandler, string) {
		root := t.TempDir()
		server, mock, handler := newServingStorageServer(t, root, directories)
		writeTestFile(t, root, "alice", db.PostTypeTiktok, "own", "pic.jpg", fileContent)
		return server, mock, handler, root
	}

	t.Run("NoCookie", func(t *testing.T) {
		server, mock, handler, _ := prepare(t, false)
		request := httptest.NewRequest(http.MethodGet, "/alice/tiktok/own/pic.jpg", nil)
		recorder := httptest.NewRecorder()

		handler.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusNotFound, recorder.Code)
		assert.NoError(t, mock.ExpectationsWereMet())
		_ = server
	})

	t.Run("InvalidCookie", func(t *testing.T) {
		server, mock, handler, _ := prepare(t, false)
		request := httptest.NewRequest(http.MethodGet, "/alice/tiktok/own/pic.jpg", nil)
		request.AddCookie(&http.Cookie{Name: "jwt", Value: "not-a-token"})
		recorder := httptest.NewRecorder()

		handler.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusNotFound, recorder.Code)
		assert.NoError(t, mock.ExpectationsWereMet())
		_ = server
	})

	t.Run("WrongUserPrefix", func(t *testing.T) {
		server, mock, handler, _ := prepare(t, false)
		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newUserRows("alice"))

		request := httptest.NewRequest(http.MethodGet, "/bob/tiktok/own/pic.jpg", nil)
		request.AddCookie(jwtCookie(t, server, "alice"))
		recorder := httptest.NewRecorder()

		handler.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusNotFound, recorder.Code)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("ServesOwnedFile", func(t *testing.T) {
		server, mock, handler, _ := prepare(t, false)
		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newUserRows("alice"))

		request := httptest.NewRequest(http.MethodGet, "/alice/tiktok/own/pic.jpg", nil)
		request.AddCookie(jwtCookie(t, server, "alice"))
		recorder := httptest.NewRecorder()

		handler.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusOK, recorder.Code)
		assert.Equal(t, fileContent, recorder.Body.String())
		assert.Equal(t, "no-store, max-age=0, must-revalidate", recorder.Header().Get("Cache-Control"))
		assert.Equal(t, "no-cache", recorder.Header().Get("Pragma"))
		assert.Equal(t, "0", recorder.Header().Get("Expires"))
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("MissingFile", func(t *testing.T) {
		server, mock, handler, _ := prepare(t, false)
		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newUserRows("alice"))

		request := httptest.NewRequest(http.MethodGet, "/alice/tiktok/own/ghost.jpg", nil)
		request.AddCookie(jwtCookie(t, server, "alice"))
		recorder := httptest.NewRecorder()

		handler.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusNotFound, recorder.Code)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("DirectoryBlockedWhenDirectoriesDisabled", func(t *testing.T) {
		server, mock, handler, root := prepare(t, false)
		if err := os.MkdirAll(filepath.Join(root, "alice", string(db.PostTypeTiktok), "empty_owner"), 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newUserRows("alice"))

		request := httptest.NewRequest(http.MethodGet, "/alice/tiktok/empty_owner/", nil)
		request.AddCookie(jwtCookie(t, server, "alice"))
		recorder := httptest.NewRecorder()

		handler.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusNotFound, recorder.Code)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("DirectoryServedWhenDirectoriesEnabled", func(t *testing.T) {
		server, mock, handler, root := prepare(t, true)
		if err := os.MkdirAll(filepath.Join(root, "alice", string(db.PostTypeTiktok), "empty_owner"), 0o755); err != nil {
			t.Fatalf("mkdir: %v", err)
		}
		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newUserRows("alice"))

		request := httptest.NewRequest(http.MethodGet, "/alice/tiktok/empty_owner/", nil)
		request.AddCookie(jwtCookie(t, server, "alice"))
		recorder := httptest.NewRecorder()

		handler.ServeHTTP(recorder, request)
		assert.Equal(t, http.StatusOK, recorder.Code)
		assert.NoError(t, mock.ExpectationsWereMet())
	})
}

// --- RPC handlers -------------------------------------------------------------

func TestRemoveFiles(t *testing.T) {
	baseTime := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)

	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.RemoveFiles(context.Background(), &v1.RemoveFilesRequest{
			Type:  v1.PostType_Instagram,
			Owner: "own",
			Post:  "post1",
			Paths: []string{"p1.jpg"},
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("RemovesFileKeepsHistoryRow", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data1")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p2.jpg", "data2")
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		remaining := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "own",
			Post:      "post1",
			PostDate:  baseTime,
			Files:     []string{"p2.jpg"},
		}
		mock.ExpectQuery("-- name: UpdateHistoryRemoveFile").
			WithArgs("p1.jpg", "instagram", "post1", "own", "alice").
			WillReturnRows(newHistoryRows(remaining))

		response, err := server.RemoveFiles(ctx, &v1.RemoveFilesRequest{
			Type:  v1.PostType_Instagram,
			Owner: "own",
			Post:  "post1",
			Paths: []string{"p1.jpg"},
		})
		assert.NoError(t, err)
		assert.Equal(t, []string{"p2.jpg"}, response.Files)
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "p1.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "p2.jpg"))
		assert.True(t, dirExists(root, "alice", db.PostTypeInstagram, "own"))
	})

	t.Run("DemoStripsCategoriesFromResponse", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data1")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p2.jpg", "data2")
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		remaining := db.History{
			Username:   "alice",
			PostType:   db.PostTypeInstagram,
			PostOwner:  "own",
			Post:       "post1",
			PostDate:   baseTime,
			Files:      []string{"p2.jpg"},
			Categories: []string{"secret"},
		}
		mock.ExpectQuery("-- name: UpdateHistoryRemoveFile").
			WithArgs("p1.jpg", "instagram", "post1", "own", "alice").
			WillReturnRows(newHistoryRows(remaining))

		response, err := server.RemoveFiles(ctx, &v1.RemoveFilesRequest{
			Type:  v1.PostType_Instagram,
			Owner: "own",
			Post:  "post1",
			Paths: []string{"p1.jpg"},
			Demo:  true,
		})
		assert.NoError(t, err)
		assert.Equal(t, []string{"p2.jpg"}, response.Files)
		assert.Equal(t, []string{}, response.Categories)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("RemovesLastFileRemovesHistoryAndOwnerDir", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "data1")
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		empty := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "own",
			Post:      "post1",
			PostDate:  baseTime,
			Files:     []string{},
		}
		mock.ExpectQuery("-- name: UpdateHistoryRemoveFile").
			WithArgs("p1.jpg", "instagram", "post1", "own", "alice").
			WillReturnRows(newHistoryRows(empty))
		mock.ExpectExec("-- name: HistoryRemove").
			WithArgs("instagram", "own", "post1", "alice").
			WillReturnResult(sqlmock.NewResult(0, 1))

		response, err := server.RemoveFiles(ctx, &v1.RemoveFilesRequest{
			Type:  v1.PostType_Instagram,
			Owner: "own",
			Post:  "post1",
			Paths: []string{"p1.jpg"},
		})
		assert.NoError(t, err)
		assert.Empty(t, response.Files)
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "own", "p1.jpg"))
		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "own"))
	})

	t.Run("MissingFileReturnsInternal", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		_, err := server.RemoveFiles(ctx, &v1.RemoveFilesRequest{
			Type:  v1.PostType_Instagram,
			Owner: "own",
			Post:  "post1",
			Paths: []string{"ghost.jpg"},
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})
}

func TestCropFile(t *testing.T) {
	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.CropFile(context.Background(), &v1.CropFileRequest{
			FileRequest: &v1.FileSubRequest{PostType: v1.PostType_Instagram, PostOwner: "own", Post: "post1", File: "pic.jpg"},
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("CropsImage", func(t *testing.T) {
		root := t.TempDir()
		server, _, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		left := color.RGBA{40, 40, 40, 255}
		right := color.RGBA{210, 210, 210, 255}
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", newTwoToneJPEGBytes(t, 8, 8, left, right))

		_, err := server.CropFile(ctx, &v1.CropFileRequest{
			FileRequest: &v1.FileSubRequest{PostType: v1.PostType_Instagram, PostOwner: "own", Post: "post1", File: "pic.jpg"},
			Corner1:     &v1.CropFileRequest_PixelCoordinate{X: 0, Y: 0},
			Corner2:     &v1.CropFileRequest_PixelCoordinate{X: 4, Y: 8},
		})
		assert.NoError(t, err)

		img := decodeTestImage(t, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
		assert.Equal(t, 4, img.Bounds().Dx())
		assert.Equal(t, 8, img.Bounds().Dy())
		assert.True(t, regionWithin(img, img.Bounds(), left, pixelTolerance), "cropped image should contain only left-half pixels")
	})

	t.Run("OutOfBoundsCropReturnsInternal", func(t *testing.T) {
		root := t.TempDir()
		server, _, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		original := newJPEGBytes(t, 8, 8, color.RGBA{90, 90, 90, 255})
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", original)

		_, err := server.CropFile(ctx, &v1.CropFileRequest{
			FileRequest: &v1.FileSubRequest{PostType: v1.PostType_Instagram, PostOwner: "own", Post: "post1", File: "pic.jpg"},
			Corner1:     &v1.CropFileRequest_PixelCoordinate{X: 4, Y: 0},
			Corner2:     &v1.CropFileRequest_PixelCoordinate{X: 12, Y: 8},
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.Equal(t, original, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
	})
}

func TestRotateFile(t *testing.T) {
	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.RotateFile(context.Background(), &v1.RotateFileRequest{
			FileRequest: &v1.FileSubRequest{PostType: v1.PostType_Instagram, PostOwner: "own", Post: "post1", File: "pic.jpg"},
			Amount:      90,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("RotatesImage", func(t *testing.T) {
		root := t.TempDir()
		server, _, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		left := color.RGBA{40, 40, 40, 255}
		right := color.RGBA{210, 210, 210, 255}
		writeTestFileBytes(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg", newTwoToneJPEGBytes(t, 8, 4, left, right))

		_, err := server.RotateFile(ctx, &v1.RotateFileRequest{
			FileRequest: &v1.FileSubRequest{PostType: v1.PostType_Instagram, PostOwner: "own", Post: "post1", File: "pic.jpg"},
			Amount:      90,
		})
		assert.NoError(t, err)

		img := decodeTestImage(t, readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "pic.jpg"))
		assert.Equal(t, 4, img.Bounds().Dx())
		assert.Equal(t, 8, img.Bounds().Dy())
	})

	t.Run("UnknownExtensionIsNoOp", func(t *testing.T) {
		root := t.TempDir()
		server, _, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		// .txt matches neither the image regexp nor the video regexp: nothing happens.
		_, err := server.RotateFile(ctx, &v1.RotateFileRequest{
			FileRequest: &v1.FileSubRequest{PostType: v1.PostType_Instagram, PostOwner: "own", Post: "post1", File: "doc.txt"},
			Amount:      90,
		})
		assert.NoError(t, err)
	})
}

func TestDuplicateFile(t *testing.T) {
	baseTime := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)

	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.DuplicateFile(context.Background(), &v1.FileSubRequest{
			PostType:  v1.PostType_Instagram,
			PostOwner: "own",
			Post:      "post1",
			File:      "p1.jpg",
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("FileNotInHistoryReturnsNotFound", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		history := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "own",
			Post:      "post1",
			PostDate:  baseTime,
			Files:     []string{"other.jpg"},
		}
		mock.ExpectQuery("-- name: HistoryGet").
			WithArgs("instagram", "post1", "alice").
			WillReturnRows(newHistoryRows(history))

		_, err := server.DuplicateFile(ctx, &v1.FileSubRequest{
			PostType:  v1.PostType_Instagram,
			PostOwner: "own",
			Post:      "post1",
			File:      "p1.jpg",
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeNotFound, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("DuplicatesFileAndUpdatesHistory", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg", "original-bytes")
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		history := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "own",
			Post:      "post1",
			PostDate:  baseTime,
			Files:     []string{"p1.jpg"},
		}
		mock.ExpectQuery("-- name: HistoryGet").
			WithArgs("instagram", "post1", "alice").
			WillReturnRows(newHistoryRows(history))
		// The duplicate file name is a generated UUID, so only its presence is checked.
		mock.ExpectQuery("-- name: UpdateHistoryDuplicateFile").
			WithArgs("p1.jpg", sqlmock.AnyArg(), "instagram", "post1", "own", "alice").
			WillReturnRows(newHistoryRows(history))

		response, err := server.DuplicateFile(ctx, &v1.FileSubRequest{
			PostType:  v1.PostType_Instagram,
			PostOwner: "own",
			Post:      "post1",
			File:      "p1.jpg",
		})
		assert.NoError(t, err)
		assert.NotEqual(t, "p1.jpg", response.File)
		assert.True(t, strings.HasSuffix(response.File, "p1.jpg"))
		assert.Equal(t, "original-bytes", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", response.File)))
		assert.Equal(t, "original-bytes", string(readStorageFile(t, root, "alice", db.PostTypeInstagram, "own", "p1.jpg")))
		assert.NoError(t, mock.ExpectationsWereMet())
	})
}
