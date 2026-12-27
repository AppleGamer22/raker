package handlers

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"connectrpc.com/connect"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/stretchr/testify/assert"
)

const testVideoSeconds = 6

// ffmpegOrSkip skips the test when ffmpeg/ffprobe are unavailable, since the video cutting relies on them.
func ffmpegOrSkip(t *testing.T) {
	t.Helper()
	for _, binary := range []string{"ffmpeg", "ffprobe"} {
		if _, err := exec.LookPath(binary); err != nil {
			t.Skipf("%s is not installed", binary)
		}
	}
}

// newTestVideo writes a synthetic MP4 (or MPEG-TS for .ts file names) with an optional audio track.
func newTestVideo(t *testing.T, root, username string, postType db.PostType, owner, fileName string, seconds int, withAudio bool) string {
	t.Helper()
	ffmpegOrSkip(t)

	fullPath := filepath.Join(root, username, string(postType), owner, fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", fullPath, err)
	}

	duration := fmt.Sprintf("duration=%d", seconds)
	args := []string{"-y", "-f", "lavfi", "-i", fmt.Sprintf("testsrc=%s:size=128x96:rate=10", duration)}
	if withAudio {
		args = append(args, "-f", "lavfi", "-i", fmt.Sprintf("sine=frequency=440:%s", duration))
	}
	args = append(args, "-pix_fmt", "yuv420p", "-shortest", fullPath)

	cmd := exec.Command("ffmpeg", args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		t.Fatalf("generate test video %s: %v: %s", fullPath, err, stderr.String())
	}

	return fullPath
}

func probeSeconds(t *testing.T, fullPath string) float64 {
	t.Helper()
	seconds, err := probeVideoDuration(fullPath)
	assert.NoError(t, err)
	return seconds
}

func newVideoSectionRequest(postType v1.PostType, start, end float64) *v1.VideoSectionRequest {
	return &v1.VideoSectionRequest{
		FileRequest: &v1.FileSubRequest{PostType: postType, PostOwner: "own", Post: "post1", File: "clip.mp4"},
		Start:       start,
		End:         end,
	}
}

func TestStorageHandler_TrimVideo(t *testing.T) {
	user := db.User{Username: "alice"}
	postType := db.PostTypeTiktok

	t.Run("TrimsMiddleSection", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)

		err := handler.TrimVideo(user, postType, "own", "clip.mp4", 1, 3)
		assert.NoError(t, err)

		assert.InDelta(t, 2, probeSeconds(t, fullPath), 0.3, "only the [1s, 3s] section should remain")
		hasAudio, err := probeVideoHasAudio(fullPath)
		assert.NoError(t, err)
		assert.True(t, hasAudio, "audio track should survive the trim")
	})

	t.Run("TrimsVideoWithoutAudio", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, false)

		err := handler.TrimVideo(user, postType, "own", "clip.mp4", 2, 4)
		assert.NoError(t, err)

		assert.InDelta(t, 2, probeSeconds(t, fullPath), 0.3)
	})

	t.Run("TrimsMPEGTSStream", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.ts", testVideoSeconds, true)

		err := handler.TrimVideo(user, postType, "own", "clip.ts", 1, 3)
		assert.NoError(t, err)

		assert.InDelta(t, 2, probeSeconds(t, fullPath), 0.3)
	})

	t.Run("EndBeyondDurationTrimsToEOF", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)

		err := handler.TrimVideo(user, postType, "own", "clip.mp4", 1, 100)
		assert.NoError(t, err)

		assert.InDelta(t, 5, probeSeconds(t, fullPath), 0.3)
	})

	t.Run("TrimmingEntireVideoError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)
		original, err := os.ReadFile(fullPath)
		assert.NoError(t, err)

		// An end beyond the duration is clamped to EOF by ffmpeg, so it covers the entire video too.
		for _, end := range []float64{testVideoSeconds, 100} {
			err := handler.TrimVideo(user, postType, "own", "clip.mp4", 0, end)
			assert.ErrorContains(t, err, "covers the entire video", end)
		}
		assert.Equal(t, original, readStorageFile(t, root, "alice", postType, "own", "clip.mp4"))
	})

	t.Run("StartAtOrAfterDurationError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)
		original, err := os.ReadFile(fullPath)
		assert.NoError(t, err)

		err = handler.TrimVideo(user, postType, "own", "clip.mp4", float64(testVideoSeconds), float64(testVideoSeconds)+2)
		assert.ErrorContains(t, err, "at or after the end")
		assert.Equal(t, original, readStorageFile(t, root, "alice", postType, "own", "clip.mp4"))
	})

	t.Run("EndNotAfterStartError", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		err := handler.TrimVideo(user, postType, "own", "clip.mp4", 3, 3)
		assert.ErrorContains(t, err, "invalid video section")
	})

	t.Run("NegativeStartError", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		err := handler.TrimVideo(user, postType, "own", "clip.mp4", -1, 3)
		assert.ErrorContains(t, err, "invalid video section")
	})

	t.Run("UnsupportedFileTypeError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", postType, "own", "pic.jpg", "not a video")

		err := handler.TrimVideo(user, postType, "own", "pic.jpg", 0, 1)
		assert.ErrorContains(t, err, "unsupported video file type")
	})

	t.Run("MissingFileError", func(t *testing.T) {
		handler := newStorageHandlerForTest(t, t.TempDir(), false)
		err := handler.TrimVideo(user, postType, "own", "ghost.mp4", 0, 1)
		assert.Error(t, err)
	})
}

func TestStorageHandler_CutOutVideo(t *testing.T) {
	user := db.User{Username: "alice"}
	postType := db.PostTypeTiktok

	t.Run("CutsOutMiddleSection", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)

		err := handler.CutOutVideo(user, postType, "own", "clip.mp4", 1, 3)
		assert.NoError(t, err)

		assert.InDelta(t, 4, probeSeconds(t, fullPath), 0.3, "the [1s, 3s] section should be removed")
		hasAudio, err := probeVideoHasAudio(fullPath)
		assert.NoError(t, err)
		assert.True(t, hasAudio, "audio track should survive the cut")
	})

	t.Run("CutsOutSectionFromStart", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)

		err := handler.CutOutVideo(user, postType, "own", "clip.mp4", 0, 2)
		assert.NoError(t, err)

		assert.InDelta(t, 4, probeSeconds(t, fullPath), 0.3)
	})

	t.Run("CutsOutSectionToEnd", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, false)

		err := handler.CutOutVideo(user, postType, "own", "clip.mp4", 4, float64(testVideoSeconds))
		assert.NoError(t, err)

		assert.InDelta(t, 4, probeSeconds(t, fullPath), 0.3)
	})

	t.Run("EndBeyondDurationCutsToEOF", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)

		err := handler.CutOutVideo(user, postType, "own", "clip.mp4", 1, 100)
		assert.NoError(t, err)

		assert.InDelta(t, 1, probeSeconds(t, fullPath), 0.3)
	})

	t.Run("CuttingEntireVideoError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)
		original, err := os.ReadFile(fullPath)
		assert.NoError(t, err)

		err = handler.CutOutVideo(user, postType, "own", "clip.mp4", 0, float64(testVideoSeconds))
		assert.ErrorContains(t, err, "covers the entire video")
		assert.Equal(t, original, readStorageFile(t, root, "alice", postType, "own", "clip.mp4"))
	})

	t.Run("CuttingOutEntireVideoWithEndBeyondDurationError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)
		original, err := os.ReadFile(fullPath)
		assert.NoError(t, err)

		err = handler.CutOutVideo(user, postType, "own", "clip.mp4", 0, 100)
		assert.ErrorContains(t, err, "covers the entire video")
		assert.Equal(t, original, readStorageFile(t, root, "alice", postType, "own", "clip.mp4"))
	})

	t.Run("StartAtOrAfterDurationError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		fullPath := newTestVideo(t, root, "alice", postType, "own", "clip.mp4", testVideoSeconds, true)
		original, err := os.ReadFile(fullPath)
		assert.NoError(t, err)

		err = handler.CutOutVideo(user, postType, "own", "clip.mp4", float64(testVideoSeconds)+1, float64(testVideoSeconds)+2)
		assert.ErrorContains(t, err, "at or after the end")
		assert.Equal(t, original, readStorageFile(t, root, "alice", postType, "own", "clip.mp4"))
	})

	t.Run("UnsupportedFileTypeError", func(t *testing.T) {
		root := t.TempDir()
		handler := newStorageHandlerForTest(t, root, false)
		writeTestFile(t, root, "alice", postType, "own", "pic.png", "not a video")

		err := handler.CutOutVideo(user, postType, "own", "pic.png", 0, 1)
		assert.ErrorContains(t, err, "unsupported video file type")
	})
}

func TestTrimVideo(t *testing.T) {
	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.TrimVideo(context.Background(), newVideoSectionRequest(v1.PostType_TikTok, 0, 1))
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("InvalidRange", func(t *testing.T) {
		server := &RakerServer{}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		_, err := server.TrimVideo(ctx, newVideoSectionRequest(v1.PostType_TikTok, 2, 1))
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
		}
	})

	t.Run("TrimsVideo", func(t *testing.T) {
		ffmpegOrSkip(t)
		root := t.TempDir()
		server, _, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		fullPath := newTestVideo(t, root, "alice", db.PostTypeTiktok, "own", "clip.mp4", testVideoSeconds, true)

		_, err := server.TrimVideo(ctx, newVideoSectionRequest(v1.PostType_TikTok, 1, 3))
		assert.NoError(t, err)
		assert.InDelta(t, 2, probeSeconds(t, fullPath), 0.3)
	})
}

func TestCutOutVideo(t *testing.T) {
	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.CutOutVideo(context.Background(), newVideoSectionRequest(v1.PostType_TikTok, 0, 1))
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("InvalidRange", func(t *testing.T) {
		server := &RakerServer{}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		_, err := server.CutOutVideo(ctx, newVideoSectionRequest(v1.PostType_TikTok, 3, 3))
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
		}
	})

	t.Run("CutsOutVideo", func(t *testing.T) {
		ffmpegOrSkip(t)
		root := t.TempDir()
		server, _, cleanup := newMockServer(t, root)
		defer cleanup()
		server.NewStorageHandler(root, false)
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		fullPath := newTestVideo(t, root, "alice", db.PostTypeTiktok, "own", "clip.mp4", testVideoSeconds, true)

		_, err := server.CutOutVideo(ctx, newVideoSectionRequest(v1.PostType_TikTok, 1, 3))
		assert.NoError(t, err)
		assert.InDelta(t, 4, probeSeconds(t, fullPath), 0.3)
	})
}
