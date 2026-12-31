package handlers

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	_ "image/jpeg"
	"io"
	"mime"
	"net/http"
	"os"
	"os/exec"
	"path"
	"regexp"
	"slices"
	"strings"
	"sync"

	_ "github.com/HugoSmits86/nativewebp"
	webp "github.com/HugoSmits86/nativewebp"

	"connectrpc.com/connect"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/cleaner"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/AppleGamer22/raker/shared"
	"github.com/charmbracelet/log"
	"github.com/disintegration/imaging"
	exif "github.com/dsoprea/go-exif/v3"
	exifcommon "github.com/dsoprea/go-exif/v3/common"
	jpegstructure "github.com/dsoprea/go-jpeg-image-structure/v2"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/emptypb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func extensionForMediaType(mediaType string) string {
	switch strings.ToLower(strings.TrimSpace(mediaType)) {
	case "image/jpeg", "image/jpg":
		return ".jpg"
	case "image/png":
		return ".png"
	case "image/webp":
		return ".webp"
	case "image/gif":
		return ".gif"
	case "video/mp4":
		return ".mp4"
	case "video/mp2t":
		return ".ts"
	default:
		return ""
	}
}

func detectResponseExtension(resp *http.Response, body io.Reader) (string, io.Reader) {
	var contentType string
	if ct := resp.Header.Get("Content-Type"); ct != "" {
		if parsed, _, err := mime.ParseMediaType(ct); err == nil {
			contentType = parsed
		}
	}

	// Sniff first 512 bytes if Content-Type is missing or generic.
	var prefix bytes.Buffer
	sniffReader := io.TeeReader(io.LimitReader(body, 512), &prefix)
	sniffedBytes, _ := io.ReadAll(sniffReader)
	combinedBody := io.MultiReader(&prefix, body)

	if contentType == "" || contentType == "application/octet-stream" {
		if len(sniffedBytes) > 0 {
			detected := http.DetectContentType(sniffedBytes)
			if parsed, _, err := mime.ParseMediaType(detected); err == nil {
				contentType = parsed
			}
		}
	}

	return extensionForMediaType(contentType), combinedBody
}

func replaceExtension(fileName, newExt string) string {
	if newExt == "" {
		return fileName
	}
	base := strings.TrimSuffix(fileName, path.Ext(fileName))
	return base + newExt
}

// RemoveFile implements [v1connect.RakerServerHandler].
func (server *RakerServer) RemoveFiles(ctx context.Context, request *v1.RemoveFilesRequest) (*v1.ScrapeResponse, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	var result db.History
	for _, file := range request.Paths {
		err := StorageHandler.Delete(user, PostTypePB2DB(request.Type), request.Owner, file)
		if err != nil {
			return nil, connect.NewError(connect.CodeInternal, err)
		}

		result, err = server.DBClient.UpdateHistoryRemoveFile(ctx, db.UpdateHistoryRemoveFileParams{
			File:      file,
			PostType:  PostTypePB2DB(request.Type),
			Post:      request.Post,
			PostOwner: request.Owner,
			Username:  user.Username,
		})
		if err != nil {
			return nil, connect.NewError(connect.CodeInternal, err)
		}
	}

	if len(result.Files) == 0 {
		err := server.DBClient.HistoryRemove(ctx, db.HistoryRemoveParams{
			PostType:  PostTypePB2DB(request.Type),
			Post:      request.Post,
			PostOwner: request.Owner,
			Username:  user.Username,
		})
		if err != nil {
			return nil, connect.NewError(connect.CodeInternal, err)
		}
	}

	return &v1.ScrapeResponse{
		Categories: responseCategories(request.Demo, result.Categories),
		PostDate:   timestamppb.New(result.PostDate),
		PostType:   request.Type,
		Files:      result.Files,
		Post:       request.Post,
		PostOwner:  request.Owner,
		Incognito:  result.Incognito,
	}, nil
}

type storageHandler struct {
	root        string
	directories bool
	fileServer  http.Handler
	server      *RakerServer
	fileLocks   sync.Map // map[string]*sync.Mutex - per-file locks to avoid concurrent ops on same file
}

var StorageHandler storageHandler

func (server *RakerServer) NewStorageHandler(root string, directories bool) *storageHandler {
	StorageHandler = storageHandler{
		root:        root,
		directories: directories,
		fileServer:  http.FileServer(http.Dir(root)),
		server:      server,
	}
	server.storageHandler = &StorageHandler
	return &StorageHandler
}

func (handler *storageHandler) ServeHTTP(writer http.ResponseWriter, request *http.Request) {
	cookie, err := request.Cookie("jwt")
	if err != nil {
		http.Error(writer, http.StatusText(http.StatusNotFound), http.StatusNotFound)
		return
	}

	u, err := handler.server.GetUserFromCookie(cookie)
	if err != nil {
		http.Error(writer, http.StatusText(http.StatusNotFound), http.StatusNotFound)
		return
	}

	if !strings.HasPrefix(request.URL.Path, fmt.Sprintf("/%s/", u.Username)) {
		http.Error(writer, http.StatusText(http.StatusNotFound), http.StatusNotFound)
		return
	}

	mediaPath := path.Join(handler.root, request.URL.Path)
	mediaPath = cleaner.Path(mediaPath)

	info, err := os.Stat(mediaPath)
	if handler.directories || (err == nil && !info.IsDir()) {
		writer.Header().Set("Cache-Control", "no-store, max-age=0, must-revalidate")
		writer.Header().Set("Pragma", "no-cache")
		writer.Header().Set("Expires", "0")
		handler.fileServer.ServeHTTP(writer, request)
	} else {
		if err != nil {
			escapedURL := cleaner.Line(request.URL.Path)
			log.Error(err, "URL", escapedURL)
		}
		http.Error(writer, http.StatusText(http.StatusNotFound), http.StatusNotFound)
	}
}

func (handler *storageHandler) Save(user db.User, media db.PostType, owner, fileName, URL string, cookies []*http.Cookie) (string, error) {
	filePath := path.Join(user.Username, string(media), owner, fileName)
	mediaPath := path.Join(handler.root, filePath)
	mediaPath = cleaner.Path(mediaPath)

	_, err := os.Stat(mediaPath)
	if err == nil {
		// return fmt.Errorf("file %s already exists", filePath)
		log.Debugf("file %s already exists", filePath)
		return cleaner.Path(fileName), nil
	}

	directoryName := path.Dir(mediaPath)
	if _, err := os.Stat(directoryName); err != nil {
		// 0o770: user+group can read, write and traverse (execute) the directory.
		const userGroupReadWriteExec = 0o770
		if err := os.MkdirAll(directoryName, userGroupReadWriteExec); err != nil {
			return "", err
		}
	}

	request, err := http.NewRequest(http.MethodGet, URL, nil)
	if err != nil {
		return "", err
	}

	switch media {
	case db.PostTypeTiktok:
		request.Header.Add("Range", "bytes=0-")
		for _, cookie := range cookies {
			request.AddCookie(cookie)
		}
		request.Header.Add("referer", "https://www.tiktok.com/")
	case db.PostTypeVsco:
		request.Header.Add("referer", "https://vsco.co/")
	}

	// request.Header.Add("referer", "https://www.instagram.com/")

	client := shared.NewClient([]string{})

	response, err := client.Do(request)
	if err != nil {
		log.Error(err)
		return "", err
	}
	defer response.Body.Close()

	statusClass := response.StatusCode / 100
	if statusClass == 4 || statusClass == 5 {
		log.Errorf("response of %d instead of media", response.StatusCode)
		return "", fmt.Errorf("response of %d instead of media", response.StatusCode)
	}

	if media == db.PostTypeVsco && response.Header.Get("Content-Type") == "video/MP2T" {
		log.Debugf("decoding stream from %s", media)
		mp4FileName := replaceExtension(fileName, ".mp4")
		mp4FilePath := path.Join(user.Username, string(media), owner, mp4FileName)
		mp4MediaPath := cleaner.Path(path.Join(handler.root, mp4FilePath))

		if _, err := os.Stat(mp4MediaPath); err == nil {
			log.Debugf("file %s already exists", mp4FilePath)
			return mp4FileName, nil
		}

		return cleaner.Path(fileName), shared.Stream2MP4(response.Body, mp4MediaPath)
	}

	ext, body := detectResponseExtension(response, response.Body)
	if ext != "" && !strings.HasSuffix(fileName, ext) {
		log.Debugf("context type of %s detected for %s", ext, filePath)
		fileName = replaceExtension(fileName, ext)
		filePath = path.Join(user.Username, string(media), owner, fileName)
		mediaPath = cleaner.Path(path.Join(handler.root, filePath))
	}

	file, err := os.Create(mediaPath)
	if err != nil {
		log.Error(err)
		return "", err
	}
	defer file.Close()

	if _, err := io.Copy(file, body); err != nil {
		log.Error(err)
		return "", err
	}

	log.Debugf("saved %s", filePath)
	return fileName, err
}

func (handler *storageHandler) SaveBundle(user db.User, media db.PostType, owner string, fileNames, URLs []string, cookies []*http.Cookie) ([]string, error) {
	if len(URLs) != len(fileNames) {
		return []string{}, errors.New("unequal length URLs & file names slices")
	}

	count := len(URLs)
	var wg sync.WaitGroup
	wg.Add(count)
	var mutex sync.Mutex
	var err error = nil

	for i := 0; i < count; i++ {
		URL := URLs[i]
		fileName := fileNames[i]
		go func(fileName, URL string, i int) {
			defer wg.Done()
			resolvedFileName, err2 := handler.Save(user, media, owner, fileName, URL, cookies)
			if err2 != nil {
				fileNames[i] = ""
				mutex.Lock()
				err = errors.Join(err, err2)
				mutex.Unlock()
				return
			}
			fileNames[i] = resolvedFileName
		}(fileName, URL, i)
	}

	wg.Wait()

	successfulFileNames := make([]string, 0, count)
	for _, fileName := range fileNames {
		if fileName != "" {
			successfulFileNames = append(successfulFileNames, fileName)
		}
	}

	return successfulFileNames, err
}

func (handler *storageHandler) Delete(user db.User, media db.PostType, owner, fileName string) error {
	filePath := path.Join(user.Username, string(media), owner, fileName)
	mediaPath := path.Join(handler.root, filePath)
	mediaPath = cleaner.Path(mediaPath)

	// Lock the file to avoid deleting while another operation (crop/rotate) is running.
	muIface, _ := handler.fileLocks.LoadOrStore(mediaPath, &sync.Mutex{})
	mu := muIface.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()

	_, err := os.Stat(mediaPath)
	if err != nil {
		return fmt.Errorf("file %s does not exists", filePath)
	}

	if err := os.Remove(mediaPath); err != nil {
		return err
	}
	log.Warnf("deleted %s", filePath)

	directoryName := path.Dir(mediaPath)
	files, err := os.ReadDir(directoryName)
	if err != nil {
		return err
	}

	if len(files) == 0 {
		if err := os.Remove(directoryName); err != nil {
			return err
		}
		log.Warnf("deleted %s", directoryName)
	}

	return nil
}

func (handler *storageHandler) LocationEXIF(user db.User, media db.PostType, owner, fileName string) (float64, float64) {
	filePath := path.Join(user.Username, string(media), owner, fileName)
	mediaPath := path.Join(handler.root, filePath)
	mediaPath = cleaner.Path(mediaPath)

	intfc, err := jpegstructure.NewJpegMediaParser().ParseFile(mediaPath)
	if err != nil {
		// log.Error(err)
		return 0, 0
	}

	sl := intfc.(*jpegstructure.SegmentList)
	rootIfd, _, err := sl.Exif()
	if err != nil {
		// log.Error(err)
		return 0, 0
	}

	gpsIfd, err := rootIfd.ChildWithIfdPath(exifcommon.IfdGpsInfoStandardIfdIdentity)
	if err != nil {
		// log.Error(err)
		return 0, 0
	}

	gpsInfo, err := gpsIfd.GpsInfo()
	if err != nil {
		// log.Error(err)
		return 0, 0
	}

	return gpsInfo.Latitude.Decimal(), gpsInfo.Longitude.Decimal()
}

var imageFileTypeRegexp = regexp.MustCompile(`\.jpe?g$|\.webp$`)

func (handler *storageHandler) transformImage(user db.User, media db.PostType, owner, fileName string, transform func(image.Image) (image.Image, error)) error {
	if !imageFileTypeRegexp.Match([]byte(fileName)) {
		return fmt.Errorf("Unsupported file type: %s", fileName)
	}

	filePath := path.Join(user.Username, string(media), owner, fileName)
	mediaPath := path.Join(handler.root, filePath)
	mediaPath = cleaner.Path(mediaPath)

	// Acquire per-file lock to prevent concurrent operations (crop/rotate/etc.) on the same file.
	// Use sync.Map with *sync.Mutex values to avoid global lock contention.
	muIface, _ := handler.fileLocks.LoadOrStore(mediaPath, &sync.Mutex{})
	mu := muIface.(*sync.Mutex)
	mu.Lock()
	defer mu.Unlock()

	tempFile, err := os.CreateTemp(path.Dir(mediaPath), "*"+fileName)
	if err != nil {
		return err
	}
	defer os.Remove(tempFile.Name())

	var exifData *exif.Ifd
	if !strings.HasSuffix(fileName, ".webp") {
		intfc, err := jpegstructure.NewJpegMediaParser().ParseFile(mediaPath)
		if err != nil {
			return err
		}
		sl := intfc.(*jpegstructure.SegmentList)
		exifData, _, _ = sl.Exif()
	}

	file, err := os.Open(mediaPath)
	if err != nil {
		return err
	}

	source, format, err := image.Decode(file)
	if closeErr := file.Close(); closeErr != nil {
		return closeErr
	}
	if err != nil {
		return err
	}

	transformed, err := transform(source)
	if err != nil {
		return err
	}

	var buf bytes.Buffer
	switch format {
	case "jpeg":
		if err := jpeg.Encode(&buf, transformed, &jpeg.Options{Quality: 100}); err != nil {
			return err
		}
	case "webp":
		if err := webp.Encode(&buf, transformed, &webp.Options{}); err != nil {
			return err
		}
	}

	if !strings.HasSuffix(fileName, ".webp") {
		newIntfc, err := jpegstructure.NewJpegMediaParser().ParseBytes(buf.Bytes())
		if err != nil {
			return err
		}
		newSL := newIntfc.(*jpegstructure.SegmentList)

		if err := preserveExifMetadata(newSL, exifData); err != nil {
			log.Warnf("skipping EXIF preservation for %s: %v", filePath, err)
		}

		if err := newSL.Write(tempFile); err != nil {
			return err
		}
	} else {
		if _, err := tempFile.Write(buf.Bytes()); err != nil {
			return err
		}
	}

	if err := tempFile.Close(); err != nil {
		return err
	}

	if err := os.Rename(tempFile.Name(), mediaPath); err != nil {
		// On Windows, renaming over an existing file can fail. Retry after removing destination.
		if removeErr := os.Remove(mediaPath); removeErr != nil {
			return err
		}
		if err2 := os.Rename(tempFile.Name(), mediaPath); err2 != nil {
			return errors.Join(err, err2)
		}
	}

	return nil
}

func preserveExifMetadata(target *jpegstructure.SegmentList, source *exif.Ifd) (err error) {
	if source == nil {
		return nil
	}

	exifBuilder, err := buildSanitizedExifBuilder(source)
	if err != nil {
		return err
	}

	if err := target.SetExif(exifBuilder); err != nil {
		return err
	}

	return nil
}

func buildSanitizedExifBuilder(source *exif.Ifd) (builder *exif.IfdBuilder, err error) {
	defer func() {
		if state := recover(); state != nil {
			err = fmt.Errorf("sanitize EXIF IFD [%s]: %v", source.IfdIdentity().UnindexedString(), state)
		}
	}()

	builder = exif.NewIfdBuilderWithExistingIfd(source)

	if thumbnailData, thumbnailErr := source.Thumbnail(); thumbnailErr == nil {
		if len(thumbnailData) > 0 {
			if err := builder.SetThumbnail(thumbnailData); err != nil {
				log.Warnf("dropping malformed EXIF thumbnail for %s: %v", source.IfdIdentity().UnindexedString(), err)
			}
		}
	} else if !errors.Is(thumbnailErr, exif.ErrNoThumbnail) {
		log.Warnf("dropping EXIF thumbnail for %s: %v", source.IfdIdentity().UnindexedString(), thumbnailErr)
	}

	children := source.Children()
	for index, entry := range source.Entries() {
		if entry.IsThumbnailOffset() || entry.IsThumbnailSize() {
			continue
		}

		if childIfdPath := entry.ChildIfdPath(); childIfdPath != "" {
			childIfd := findChildIfdForEntry(children, index)
			if childIfd == nil {
				log.Warnf("dropping EXIF child IFD with no matching child for %s tag 0x%04x", source.IfdIdentity().UnindexedString(), entry.TagId())
				continue
			}

			if childIfd.IfdIdentity().TagId() != 0xffff && childIfd.IfdIdentity().TagId() != entry.TagId() {
				log.Warnf("dropping EXIF child IFD with mismatched tag ID for %s tag 0x%04x", source.IfdIdentity().UnindexedString(), entry.TagId())
				continue
			}

			childBuilder, childErr := buildSanitizedExifBuilder(childIfd)
			if childErr != nil {
				log.Warnf("dropping malformed EXIF child IFD for %s tag 0x%04x: %v", source.IfdIdentity().UnindexedString(), entry.TagId(), childErr)
				continue
			}

			if err := builder.AddChildIb(childBuilder); err != nil {
				log.Warnf("dropping malformed EXIF child IFD for %s tag 0x%04x: %v", source.IfdIdentity().UnindexedString(), entry.TagId(), err)
				continue
			}
			continue
		}

		rawBytes, rawErr := entry.GetRawBytes()
		if rawErr != nil {
			log.Warnf("dropping malformed EXIF tag for %s tag 0x%04x: %v", source.IfdIdentity().UnindexedString(), entry.TagId(), rawErr)
			continue
		}

		bt := exif.NewBuilderTag(
			source.IfdIdentity().UnindexedString(),
			entry.TagId(),
			entry.TagType(),
			exif.NewIfdBuilderTagValueFromBytes(rawBytes),
			source.ByteOrder(),
		)

		if err := builder.Set(bt); err != nil {
			log.Warnf("dropping malformed EXIF tag for %s tag 0x%04x: %v", source.IfdIdentity().UnindexedString(), entry.TagId(), err)
			continue
		}
	}

	if nextIfd := source.NextIfd(); nextIfd != nil {
		nextBuilder, nextErr := buildSanitizedExifBuilder(nextIfd)
		if nextErr != nil {
			log.Warnf("dropping malformed EXIF sibling IFD for %s: %v", source.IfdIdentity().UnindexedString(), nextErr)
		} else if err := builder.SetNextIb(nextBuilder); err != nil {
			log.Warnf("dropping malformed EXIF sibling IFD for %s: %v", source.IfdIdentity().UnindexedString(), err)
		}
	}

	return builder, nil
}

func findChildIfdForEntry(children []*exif.Ifd, parentTagIndex int) *exif.Ifd {
	for _, childIfd := range children {
		if childIfd.ParentTagIndex() == parentTagIndex {
			return childIfd
		}
	}

	return nil
}

func (handler *storageHandler) CropImage(user db.User, media db.PostType, owner, fileName string, crop image.Rectangle) error {
	return handler.transformImage(user, media, owner, fileName, func(source image.Image) (image.Image, error) {
		bounds := source.Bounds()
		if crop.Min.X < bounds.Min.X || crop.Min.Y < bounds.Min.Y || crop.Max.X > bounds.Max.X || crop.Max.Y > bounds.Max.Y {
			return nil, fmt.Errorf("crop rectangle %v is outside image bounds %v", crop, bounds)
		}

		destination := image.NewRGBA(crop)
		draw.Draw(destination, destination.Bounds(), source, crop.Min, draw.Src)
		return destination, nil
	})
}

func (handler *storageHandler) RotateImage(user db.User, media db.PostType, owner, fileName string, amount int) error {
	return handler.transformImage(user, media, owner, fileName, func(source image.Image) (image.Image, error) {
		return imaging.Rotate(source, float64(amount), color.White), nil
	})
}

func (handler *storageHandler) RotateVideo(user db.User, media db.PostType, owner, fileName string, amount int, args ...string) error {
	if !videoFileTypeRegexp.MatchString(fileName) {
		return fmt.Errorf("unsupported video file type: %s", fileName)
	}

	filePath := path.Join(user.Username, string(media), owner, fileName)
	mediaPath := path.Join(handler.root, filePath)
	mediaPath = cleaner.Path(mediaPath)
	tempPath := strings.Replace(mediaPath, fileName, "_"+fileName, 1)

	transpose := "transpose=1"
	if amount == -90 {
		transpose = "transpose=2"
	}

	// ffmpeg -i input.mp4 -vf "transpose=1" -c:a copy output.mp4

	cmd := exec.Command("ffmpeg", "-i", mediaPath, "-vf", transpose, "-c:a", "copy", tempPath)
	// cmd.Stdout = os.Stdout
	// cmd.Stderr = os.Stderr

	if err := cmd.Run(); err != nil {
		return err
	}

	if err := os.Rename(tempPath, mediaPath); err != nil {
		// On Windows, renaming over an existing file can fail. Retry after removing destination.
		if removeErr := os.Remove(mediaPath); removeErr != nil {
			return err
		}
		if err2 := os.Rename(tempPath, mediaPath); err2 != nil {
			return errors.Join(err, err2)
		}
	}
	return nil
}

func (handler *storageHandler) DuplicateFile(user db.User, media db.PostType, owner, fileName string) (string, error) {
	filePath := path.Join(user.Username, string(media), owner, fileName)
	mediaPath := path.Join(handler.root, filePath)
	mediaPath = cleaner.Path(mediaPath)
	duplicateFileName := uuid.NewString() + fileName
	duplicatePath := strings.Replace(mediaPath, fileName, duplicateFileName, 1)

	src, err := os.Open(mediaPath)
	if err != nil {
		return "", fmt.Errorf("failed to open source file: %w", err)
	}
	defer src.Close()

	dst, err := os.Create(duplicatePath)
	if err != nil {
		return "", fmt.Errorf("failed to create destination file: %w", err)
	}
	defer dst.Close()

	_, err = io.Copy(dst, src)
	if err != nil {
		return "", fmt.Errorf("failed to copy data: %w", err)
	}

	return duplicateFileName, dst.Sync()
}

// CropFile implements [v1connect.RakerServerHandler].
func (server *RakerServer) CropFile(ctx context.Context, request *v1.CropFileRequest) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	crop := image.Rect(int(request.Corner1.X), int(request.Corner1.Y), int(request.Corner2.X), int(request.Corner2.Y))

	err := StorageHandler.CropImage(user, PostTypePB2DB(request.FileRequest.PostType), request.FileRequest.PostOwner, request.FileRequest.File, crop)
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	return nil, nil
}

// RotateFile implements [v1connect.RakerServerHandler].
func (server *RakerServer) RotateFile(ctx context.Context, request *v1.RotateFileRequest) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	switch {
	case imageFileTypeRegexp.Match([]byte(request.FileRequest.File)):
		err := StorageHandler.RotateImage(user, PostTypePB2DB(request.FileRequest.PostType), request.FileRequest.PostOwner, request.FileRequest.File, -int(request.Amount))
		if err != nil {
			log.Error(err)
			return nil, connect.NewError(connect.CodeInternal, err)
		}
	case videoFileTypeRegexp.MatchString(request.FileRequest.File):
		err := StorageHandler.RotateVideo(user, PostTypePB2DB(request.FileRequest.PostType), request.FileRequest.PostOwner, request.FileRequest.File, int(request.Amount))
		if err != nil {
			log.Error(err)
			return nil, connect.NewError(connect.CodeInternal, err)
		}
	}

	return nil, nil
}

// DuplicateFile implements [v1connect.RakerServerHandler].
func (server *RakerServer) DuplicateFile(ctx context.Context, request *v1.FileSubRequest) (*v1.FileSubRequest, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	history, err := server.DBClient.HistoryGet(ctx, db.HistoryGetParams{
		Username: user.Username,
		PostType: PostTypePB2DB(request.PostType),
		Post:     request.Post,
	})
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	} else if !slices.Contains(history.Files, request.File) {
		return nil, connect.NewError(connect.CodeNotFound, fmt.Errorf("post %s/%s doesn't include file %s", PostTypePB2DB(request.PostType), request.Post, request.File))
	}

	duplicateFileName, err := StorageHandler.DuplicateFile(user, PostTypePB2DB(request.PostType), request.PostOwner, request.File)
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	_, err = server.DBClient.UpdateHistoryDuplicateFile(ctx, db.UpdateHistoryDuplicateFileParams{
		Username:  user.Username,
		PostType:  PostTypePB2DB(request.PostType),
		PostOwner: history.PostOwner,
		Post:      request.Post,
		File:      request.File,
		Duplicate: duplicateFileName,
	})
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return &v1.FileSubRequest{
		PostType:  request.PostType,
		PostOwner: request.PostOwner,
		Post:      request.Post,
		File:      duplicateFileName,
	}, nil
}

func (handler *storageHandler) ownerDir(user db.User, media db.PostType, owner string) string {
	return cleaner.Path(path.Join(handler.root, user.Username, string(media), owner))
}

func (handler *storageHandler) filePath(user db.User, media db.PostType, owner, fileName string) string {
	return cleaner.Path(path.Join(handler.root, user.Username, string(media), owner, fileName))
}

func (handler *storageHandler) lockFilePair(pathA, pathB string) func() {
	if pathA == pathB {
		muIface, _ := handler.fileLocks.LoadOrStore(pathA, &sync.Mutex{})
		mu := muIface.(*sync.Mutex)
		mu.Lock()
		return mu.Unlock
	}

	first, second := pathA, pathB
	if first > second {
		first, second = second, first
	}

	muFirstIface, _ := handler.fileLocks.LoadOrStore(first, &sync.Mutex{})
	muFirst := muFirstIface.(*sync.Mutex)
	muFirst.Lock()

	muSecondIface, _ := handler.fileLocks.LoadOrStore(second, &sync.Mutex{})
	muSecond := muSecondIface.(*sync.Mutex)
	muSecond.Lock()

	return func() {
		muSecond.Unlock()
		muFirst.Unlock()
	}
}

// OwnerDirExists reports whether an owner directory (or entry) already exists on disk.
func (handler *storageHandler) OwnerDirExists(user db.User, media db.PostType, owner string) (bool, error) {
	_, err := os.Stat(handler.ownerDir(user, media, owner))
	if err == nil {
		return true, nil
	}
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return false, err
}

// RenameOwnerDir renames an owner's storage directory when the target owner folder does not exist.
func (handler *storageHandler) RenameOwnerDir(user db.User, media db.PostType, oldOwner, newOwner string) error {
	oldDir := handler.ownerDir(user, media, oldOwner)
	newDir := handler.ownerDir(user, media, newOwner)

	if _, err := os.Stat(oldDir); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}

	if _, err := os.Stat(newDir); err == nil {
		return fmt.Errorf("destination directory %s already exists", newDir)
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}

	return os.Rename(oldDir, newDir)
}

func (handler *storageHandler) moveFile(srcPath, dstPath string) (bool, error) {
	unlock := handler.lockFilePair(srcPath, dstPath)
	defer unlock()

	_, srcErr := os.Stat(srcPath)
	_, dstErr := os.Stat(dstPath)

	if srcErr != nil {
		if errors.Is(srcErr, os.ErrNotExist) {
			if dstErr == nil {
				// Already present at destination; nothing to move and nothing to roll back.
				return false, nil
			}
			if errors.Is(dstErr, os.ErrNotExist) {
				return false, fmt.Errorf("file %s does not exist", srcPath)
			}
			return false, dstErr
		}
		return false, srcErr
	}

	if dstErr == nil {
		return false, fmt.Errorf("destination file %s already exists", dstPath)
	} else if !errors.Is(dstErr, os.ErrNotExist) {
		return false, dstErr
	}

	if err := os.MkdirAll(path.Dir(dstPath), 0o755); err != nil {
		return false, err
	}

	if err := os.Rename(srcPath, dstPath); err != nil {
		return false, err
	}

	return true, nil
}

// MoveFiles progressively moves files from oldOwner to newOwner, rolling back moved files on failure.
func (handler *storageHandler) MoveFiles(user db.User, media db.PostType, oldOwner, newOwner string, fileNames []string) ([]string, error) {
	movedFiles := make([]string, 0, len(fileNames))
	for _, fileName := range fileNames {
		srcPath := handler.filePath(user, media, oldOwner, fileName)
		dstPath := handler.filePath(user, media, newOwner, fileName)

		moved, err := handler.moveFile(srcPath, dstPath)
		if err != nil {
			if rollbackErr := handler.RollbackMovedFiles(user, media, oldOwner, newOwner, movedFiles); rollbackErr != nil {
				return nil, errors.Join(err, rollbackErr)
			}
			return nil, err
		}
		if moved {
			movedFiles = append(movedFiles, fileName)
		}
	}
	return movedFiles, nil
}

// RollbackMovedFiles moves previously moved files back from newOwner to oldOwner.
func (handler *storageHandler) RollbackMovedFiles(user db.User, media db.PostType, oldOwner, newOwner string, movedFiles []string) error {
	var rollbackErr error
	for i := len(movedFiles) - 1; i >= 0; i-- {
		fileName := movedFiles[i]
		srcPath := handler.filePath(user, media, newOwner, fileName)
		dstPath := handler.filePath(user, media, oldOwner, fileName)
		if _, err := handler.moveFile(srcPath, dstPath); err != nil {
			rollbackErr = errors.Join(rollbackErr, err)
		}
	}
	return rollbackErr
}

// RemoveEmptyOwnerDir deletes the owner's storage directory if it exists and is empty.
func (handler *storageHandler) RemoveEmptyOwnerDir(user db.User, media db.PostType, owner string) error {
	ownerDir := handler.ownerDir(user, media, owner)
	entries, err := os.ReadDir(ownerDir)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}

	if len(entries) == 0 {
		if err := os.Remove(ownerDir); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}
