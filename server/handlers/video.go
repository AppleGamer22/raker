package handlers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"connectrpc.com/connect"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/charmbracelet/log"
	"google.golang.org/protobuf/types/known/emptypb"
)

// videoFileTypeRegexp matches the video file extensions raker cuts with ffmpeg: MP4 and WebM files.
var videoFileTypeRegexp = regexp.MustCompile(`\.(mp4|webm)$`)

// videoCutTimeout bounds a single ffmpeg invocation, so a hung encoder cannot hold a per-file lock (and the RPC) forever.
const videoCutTimeout = 10 * time.Minute

// secondsErrorTolerance absorbs floating point rounding when comparing requested seconds against ffprobe durations.
const secondsErrorTolerance = 1e-6

// formatSeconds renders seconds for an ffmpeg argument without scientific notation.
func formatSeconds(seconds float64) string {
	return strconv.FormatFloat(seconds, 'f', -1, 64)
}

// runFFmpeg runs one ffmpeg invocation, failing with the tail of its stderr when it exits abnormally.
func runFFmpeg(args ...string) error {
	ctx, cancel := context.WithTimeout(context.Background(), videoCutTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, "ffmpeg", args...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		stderrTail := stderr.String()
		if len(stderrTail) > 2048 {
			stderrTail = stderrTail[len(stderrTail)-2048:]
		}
		if ctx.Err() != nil {
			return fmt.Errorf("ffmpeg timed out after %s: %s", videoCutTimeout, strings.TrimSpace(stderrTail))
		}
		return fmt.Errorf("ffmpeg %s: %w: %s", strings.Join(args, " "), err, strings.TrimSpace(stderrTail))
	}

	return nil
}

// probeVideoDuration returns the duration of the video at mediaPath in seconds.
func probeVideoDuration(mediaPath string) (float64, error) {
	cmd := exec.Command("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", mediaPath)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		return 0, fmt.Errorf("ffprobe duration of %s: %w: %s", mediaPath, err, strings.TrimSpace(stderr.String()))
	}

	duration, err := strconv.ParseFloat(strings.TrimSpace(stdout.String()), 64)
	if err != nil {
		return 0, fmt.Errorf("parse duration of %s: %w", mediaPath, err)
	}

	return duration, nil
}

// probeVideoHasAudio reports whether the video at mediaPath has at least one audio stream.
func probeVideoHasAudio(mediaPath string) (bool, error) {
	cmd := exec.Command("ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", mediaPath)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	if err := cmd.Run(); err != nil {
		return false, fmt.Errorf("ffprobe audio streams of %s: %w: %s", mediaPath, err, strings.TrimSpace(stderr.String()))
	}

	return strings.TrimSpace(stdout.String()) != "", nil
}

// trimArgs builds the ffmpeg arguments that keep only the [start, end] section of the video: the video is
// re-encoded (so the cut is frame-accurate even mid-GOP) while audio is stream-copied.
func trimArgs(mediaPath, fileName string, duration, start, end float64) ([]string, error) {
	if start >= duration-secondsErrorTolerance {
		return nil, fmt.Errorf("video section start %ss is at or after the end of %s (%ss)", formatSeconds(start), fileName, formatSeconds(duration))
	}

	return []string{
		"-y",
		"-nostdin",
		"-ss", formatSeconds(start),
		"-i", mediaPath,
		"-t", formatSeconds(end - start),
		"-map", "0:v:0",
		"-map", "0:a:0?",
		"-c:a", "copy",
	}, nil
}

// cutOutArgs builds the ffmpeg arguments that remove the [start, end] section from the video, keeping everything before and after it.
func cutOutArgs(mediaPath, fileName string, duration, start, end float64) ([]string, error) {
	if start >= duration-secondsErrorTolerance {
		return nil, fmt.Errorf("video section start %ss is at or after the end of %s (%ss)", formatSeconds(start), fileName, formatSeconds(duration))
	}

	if end > duration {
		end = duration
	}

	// Sections touching either end leave a single continuous segment, so the plain trim suffices.
	switch {
	case start <= secondsErrorTolerance:
		return []string{
			"-y",
			"-nostdin",
			"-ss", formatSeconds(end),
			"-i", mediaPath,
			"-map", "0:v:0",
			"-map", "0:a:0?",
			"-c:a", "copy",
		}, nil
	case end >= duration-secondsErrorTolerance:
		return []string{
			"-y",
			"-nostdin",
			"-i", mediaPath,
			"-t", formatSeconds(start),
			"-map", "0:v:0",
			"-map", "0:a:0?",
			"-c:a", "copy",
		}, nil
	}

	// Interior sections leave two segments (before and after the removed one), which are re-encoded and concatenated back together.
	startSeconds := formatSeconds(start)
	endSeconds := formatSeconds(end)

	hasAudio, err := probeVideoHasAudio(mediaPath)
	if err != nil {
		return nil, err
	}

	var filter string
	if hasAudio {
		filter = fmt.Sprintf(
			"[0:v]trim=end=%s,setpts=PTS-STARTPTS[v0];[0:a]atrim=end=%s,asetpts=PTS-STARTPTS[a0];[0:v]trim=start=%s,setpts=PTS-STARTPTS[v1];[0:a]atrim=start=%s,asetpts=PTS-STARTPTS[a1];[v0][a0][v1][a1]concat=n=2:v=1:a=1[outv][outa]",
			startSeconds, startSeconds, endSeconds, endSeconds,
		)
	} else {
		filter = fmt.Sprintf(
			"[0:v]trim=end=%s,setpts=PTS-STARTPTS[v0];[0:v]trim=start=%s,setpts=PTS-STARTPTS[v1];[v0][v1]concat=n=2:v=1:a=0[outv]",
			startSeconds, endSeconds,
		)
	}

	args := []string{
		"-y",
		"-nostdin",
		"-i", mediaPath,
		"-filter_complex", filter,
		"-map", "[outv]",
	}
	if hasAudio {
		args = append(args, "-map", "[outa]")
	}

	return args, nil
}

// cutVideo rewrites the video at fileName in place, either keeping only the [start, end] section (trim) or
// removing it while keeping the rest (cut out). All times are in seconds from the beginning of the video.
// Sections that cover the entire video are rejected: cutting them out would leave an empty video, and
// trimming them would pointlessly re-encode an unchanged video.
func (handler *storageHandler) cutVideo(user db.User, media db.PostType, owner, fileName string, cutOut bool, start, end float64) error {
	if !videoFileTypeRegexp.MatchString(fileName) {
		return fmt.Errorf("unsupported video file type: %s", fileName)
	}

	if start < 0 || end <= start {
		return fmt.Errorf("invalid video section [%s, %s]", formatSeconds(start), formatSeconds(end))
	}

	mediaPath := handler.filePath(user, media, owner, fileName)

	// Acquire the per-file lock to prevent concurrent operations (crop/rotate/cut/delete) on the same file.
	muIface, _ := handler.fileLocks.LoadOrStore(mediaPath, &sync.Mutex{})
	mu := muIface.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()

	duration, err := probeVideoDuration(mediaPath)
	if err != nil {
		return err
	}

	if start <= secondsErrorTolerance && end >= duration-secondsErrorTolerance {
		return fmt.Errorf("video section [%ss, %ss] covers the entire video %s", formatSeconds(start), formatSeconds(end), fileName)
	}

	var args []string
	if cutOut {
		args, err = cutOutArgs(mediaPath, fileName, duration, start, end)
	} else {
		args, err = trimArgs(mediaPath, fileName, duration, start, end)
	}
	if err != nil {
		return err
	}

	tempFile, err := os.CreateTemp(path.Dir(mediaPath), "*"+fileName)
	if err != nil {
		return err
	}
	tempPath := tempFile.Name()
	if err := tempFile.Close(); err != nil {
		_ = os.Remove(tempPath)
		return err
	}
	defer os.Remove(tempPath)

	if err := runFFmpeg(append(args, tempPath)...); err != nil {
		return err
	}

	if err := os.Rename(tempPath, mediaPath); err != nil {
		// On Windows, renaming over an existing file can fail. Retry after removing destination.
		if removeErr := os.Remove(mediaPath); removeErr != nil {
			return err
		}
		if renameErr := os.Rename(tempPath, mediaPath); renameErr != nil {
			return errors.Join(err, renameErr)
		}
	}

	log.Debugf("cut %s into [%s, %s] (cut out: %t)", mediaPath, formatSeconds(start), formatSeconds(end), cutOut)
	return nil
}

// TrimVideo keeps only the [start, end] section of the video, in place.
func (handler *storageHandler) TrimVideo(user db.User, media db.PostType, owner, fileName string, start, end float64) error {
	return handler.cutVideo(user, media, owner, fileName, false, start, end)
}

// CutOutVideo removes the [start, end] section from the video, keeping everything before and after it.
func (handler *storageHandler) CutOutVideo(user db.User, media db.PostType, owner, fileName string, start, end float64) error {
	return handler.cutVideo(user, media, owner, fileName, true, start, end)
}

func validateVideoSection(request *v1.VideoSectionRequest) error {
	if request.Start < 0 || request.End <= request.Start {
		return connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("invalid video section [%s, %s]", formatSeconds(request.Start), formatSeconds(request.End)))
	}
	return nil
}

// TrimVideo implements [v1connect.RakerServerHandler].
func (server *RakerServer) TrimVideo(ctx context.Context, request *v1.VideoSectionRequest) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	if err := validateVideoSection(request); err != nil {
		return nil, err
	}

	err := server.storage().TrimVideo(user, PostTypePB2DB(request.FileRequest.PostType), request.FileRequest.PostOwner, request.FileRequest.File, request.Start, request.End)
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return nil, nil
}

// CutOutVideo implements [v1connect.RakerServerHandler].
func (server *RakerServer) CutOutVideo(ctx context.Context, request *v1.VideoSectionRequest) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	if err := validateVideoSection(request); err != nil {
		return nil, err
	}

	err := server.storage().CutOutVideo(user, PostTypePB2DB(request.FileRequest.PostType), request.FileRequest.PostOwner, request.FileRequest.File, request.Start, request.End)
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return nil, nil
}
