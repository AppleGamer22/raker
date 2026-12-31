package handlers

import (
	"context"
	"database/sql"
	"errors"
	"math"
	"sort"
	"strings"

	"connectrpc.com/connect"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/charmbracelet/log"
	"google.golang.org/genproto/googleapis/type/latlng"
	"google.golang.org/protobuf/types/known/emptypb"
	"google.golang.org/protobuf/types/known/timestamppb"
)

func PostTypeDB2PB(pt db.PostType) v1.PostType {
	switch pt {
	case db.PostTypeInstagram:
		return v1.PostType_Instagram
	case db.PostTypeHighlight:
		return v1.PostType_Highlight
	case db.PostTypeStory:
		return v1.PostType_Story
	case db.PostTypeThreads:
		return v1.PostType_Threads
	case db.PostTypeTiktok:
		return v1.PostType_TikTok
	case db.PostTypeSnapchat:
		return v1.PostType_Snapchat
	case db.PostTypeVsco:
		return v1.PostType_VSCO
	default:
		return v1.PostType_Instagram
	}
}

func PostTypePB2DB(pt v1.PostType) db.PostType {
	switch pt {
	case v1.PostType_Instagram:
		return db.PostTypeInstagram
	case v1.PostType_Highlight:
		return db.PostTypeHighlight
	case v1.PostType_Story:
		return db.PostTypeStory
	case v1.PostType_Threads:
		return db.PostTypeThreads
	case v1.PostType_TikTok:
		return db.PostTypeTiktok
	case v1.PostType_Snapchat:
		return db.PostTypeSnapchat
	case v1.PostType_VSCO:
		return db.PostTypeVsco
	default:
		return db.PostTypeInstagram
	}
}

func Timestamp2NullTime(timestamp *timestamppb.Timestamp) sql.NullTime {
	if timestamp == nil || timestamp.GetSeconds() == 0 {
		return sql.NullTime{}
	}
	t := timestamp.AsTime()
	return sql.NullTime{
		Time:  t,
		Valid: !t.IsZero(),
	}
}

// responseCategories strips categories from a response in demo mode.
func responseCategories(demo bool, categories []string) []string {
	if demo {
		return []string{}
	}
	return categories
}

func HistoryToScrapeResponse(user db.User, history db.History, demo bool) *v1.ScrapeResponse {
	return &v1.ScrapeResponse{
		PostOwner:  history.PostOwner,
		Post:       history.Post,
		Files:      history.Files,
		PostDate:   timestamppb.New(history.PostDate),
		Categories: responseCategories(demo, history.Categories),
		Incognito:  history.Incognito,
		PostType:   PostTypeDB2PB(history.PostType),
		Coordinates: func() *latlng.LatLng {
			if !history.Coordinates.Valid || (history.Coordinates.Point.X == 0 && history.Coordinates.Point.Y == 0) {
				return nil
			}
			return &latlng.LatLng{
				Latitude:  history.Coordinates.Point.X,
				Longitude: history.Coordinates.Point.Y,
			}
		}(),
	}
}

// GetHistory implements [v1connect.RakerServerHandler].
func (server *RakerServer) GetHistory(ctx context.Context, request *v1.GetHistoryRequest) (*v1.ScrapeResponse, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	if _, ok := v1.PostType_name[int32(request.Type)]; !ok {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("invalid post type"))
	}

	history, err := server.DBClient.HistoryGetByOwner(ctx, db.HistoryGetByOwnerParams{
		PostType:  PostTypePB2DB(request.Type),
		PostOwner: request.Owner,
		Post:      request.Post,
		Username:  user.Username,
	})
	if errors.Is(err, sql.ErrNoRows) {
		return nil, connect.NewError(connect.CodeNotFound, err)
	}
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return HistoryToScrapeResponse(user, history, request.Demo), nil
}

// SearchHistory implements [v1connect.RakerServerHandler].
func (server *RakerServer) SearchHistory(ctx context.Context, request *v1.HistoryRequest) (*v1.HistoryResponse, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	postTypes := make([]db.PostType, 0, len(request.Types))
	for _, postType := range request.Types {
		postTypes = append(postTypes, PostTypePB2DB(postType))
	}

	var count int64
	var err error

	if !request.OnlyWithCoordinates {
		count, err = server.DBClient.HistoryCount(context.Background(), db.HistoryCountParams{
			PostTypes:           postTypes,
			Demo:                request.Demo,
			Exclusive:           request.Exclusive,
			Categories:          request.Categories,
			UserCategories:      user.Categories,
			PostOwners:          request.Owners,
			Username:            user.Username,
			OnlyWithCoordinates: request.OnlyWithCoordinates,
			OnlyVideo:           request.OnlyVideo,
			FromDate:            Timestamp2NullTime(request.FromDate),
			ToDate:              Timestamp2NullTime(request.ToDate),
		})
		if err != nil {
			return &v1.HistoryResponse{}, connect.NewError(connect.CodeInternal, err)
		}
	}

	page := request.Page
	pages := int64(math.Ceil(float64(count) / float64(request.PageSize)))
	if pages == 0 {
		page = 1
		// pages = 1
	} else if page > pages {
		page = pages
	}

	if request.Exclusive {
		sort.Strings(request.Categories)
	}

	histories, err := server.DBClient.HistoryGetPage(context.Background(), db.HistoryGetPageParams{
		PostTypes:           postTypes,
		Demo:                request.Demo,
		Exclusive:           request.Exclusive,
		Categories:          request.Categories,
		UserCategories:      user.Categories,
		PostOwners:          request.Owners,
		Username:            user.Username,
		Page:                int32((page - 1) * int64(request.PageSize)),
		PageSize:            30,
		OnlyWithCoordinates: request.OnlyWithCoordinates,
		OnlyVideo:           request.OnlyVideo,
		FromDate:            Timestamp2NullTime(request.FromDate),
		ToDate:              Timestamp2NullTime(request.ToDate),
	})

	if err != nil {
		return &v1.HistoryResponse{}, connect.NewError(connect.CodeInternal, err)
	}

	if request.OnlyWithCoordinates {
		count = int64(len(histories))
	}

	return &v1.HistoryResponse{
		TotalCount: count,
		Histories: (func() []*v1.ScrapeResponse {
			output := make([]*v1.ScrapeResponse, 0, len(histories))
			for _, history := range histories {
				output = append(output, HistoryToScrapeResponse(user, history, request.Demo))
			}
			return output
		})(),
	}, nil
}

// SearchHistoryOwners implements [v1connect.RakerServerHandler].
func (server *RakerServer) SearchHistoryOwners(ctx context.Context, request *v1.HistoryOwnersRequest) (*v1.HistoryOwnersResponse, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	postTypes := make([]db.PostType, 0, len(request.Types))
	for _, postType := range request.Types {
		postTypes = append(postTypes, PostTypePB2DB(postType))
	}

	result, err := server.DBClient.HistoryOwners(ctx, db.HistoryOwnersParams{
		PostTypes:           postTypes,
		Demo:                request.Demo,
		Exclusive:           request.Exclusive,
		Categories:          request.Categories,
		UserCategories:      user.Categories,
		PostOwner:           request.Owner,
		Username:            user.Username,
		OnlyWithCoordinates: request.OnlyWithCoordinates,
		OnlyVideo:           request.OnlyVideo,
		FromDate:            Timestamp2NullTime(request.FromDate),
		ToDate:              Timestamp2NullTime(request.ToDate),
	})

	if err != nil {
		return &v1.HistoryOwnersResponse{}, connect.NewError(connect.CodeInternal, err)
	}

	return &v1.HistoryOwnersResponse{
		Owners: func() []*v1.HistoryOwnersResponse_HistoryOwner {
			owners := make([]*v1.HistoryOwnersResponse_HistoryOwner, 0, len(result))
			for _, historyOwner := range result {
				owners = append(owners, &v1.HistoryOwnersResponse_HistoryOwner{
					Owner: historyOwner.PostOwner,
					Type:  PostTypeDB2PB(historyOwner.PostType),
				})
			}
			return owners
		}(),
	}, nil
}

func isValidOwnerSegment(owner string) bool {
	if owner == "" || owner == "." || owner == ".." {
		return false
	}
	return !strings.ContainsAny(owner, "/\\\r\n")
}

// RenamePostOwner implements [v1connect.RakerServerHandler].
func (server *RakerServer) RenamePostOwner(ctx context.Context, request *v1.RenamePostOwnerRequest) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	if _, ok := v1.PostType_name[int32(request.Type)]; !ok {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("invalid post type"))
	}
	postType := PostTypePB2DB(request.Type)

	oldOwner := strings.TrimSpace(request.OldOwner)
	newOwner := strings.TrimSpace(request.NewOwner)
	if !isValidOwnerSegment(oldOwner) || !isValidOwnerSegment(newOwner) {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("invalid post owner"))
	}

	if !request.UpdateAll && request.GetPost() == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("post is required when update_all is false"))
	}

	if oldOwner == newOwner {
		return &emptypb.Empty{}, nil
	}

	if server.DBConnection == nil {
		return nil, connect.NewError(connect.CodeInternal, errors.New("database connection is not initialized"))
	}

	if !request.UpdateAll {
		history, err := server.DBClient.HistoryGetByOwner(ctx, db.HistoryGetByOwnerParams{
			PostType:  postType,
			PostOwner: oldOwner,
			Post:      request.GetPost(),
			Username:  user.Username,
		})
		if err != nil {
			if errors.Is(err, sql.ErrNoRows) {
				return nil, connect.NewError(connect.CodeNotFound, err)
			}
			return nil, connect.NewError(connect.CodeInternal, err)
		}

		if err := server.migrateHistoriesProgressively(ctx, user, postType, oldOwner, newOwner, []db.History{history}); err != nil {
			return nil, connect.NewError(connect.CodeInternal, err)
		}

		return &emptypb.Empty{}, nil
	}

	histories, err := server.DBClient.HistoriesByOwner(ctx, db.HistoriesByOwnerParams{
		PostType:  postType,
		PostOwner: oldOwner,
		Username:  user.Username,
	})
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	if len(histories) == 0 {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("no posts found for owner"))
	}

	existingCount, err := server.DBClient.HistoryCountByOwner(ctx, db.HistoryCountByOwnerParams{
		PostType:  postType,
		PostOwner: newOwner,
		Username:  user.Username,
	})
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	storage := server.storage()
	dirExists, err := storage.OwnerDirExists(user, postType, newOwner)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	if existingCount == 0 && !dirExists {
		if err := server.renameOwnerFolder(ctx, storage, user, postType, oldOwner, newOwner); err != nil {
			return nil, connect.NewError(connect.CodeInternal, err)
		}
		return &emptypb.Empty{}, nil
	}

	if err := server.migrateHistoriesProgressively(ctx, user, postType, oldOwner, newOwner, histories); err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return &emptypb.Empty{}, nil
}

func (server *RakerServer) renameOwnerFolder(
	ctx context.Context,
	storage *storageHandler,
	user db.User,
	postType db.PostType,
	oldOwner, newOwner string,
) error {
	tx, err := server.DBConnection.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	qtx := server.DBClient.WithTx(tx)
	if err := qtx.HistoryUpdateOwner(ctx, db.HistoryUpdateOwnerParams{
		NewOwner: newOwner,
		PostType: postType,
		OldOwner: oldOwner,
		Username: user.Username,
	}); err != nil {
		return err
	}

	if err := storage.RenameOwnerDir(user, postType, oldOwner, newOwner); err != nil {
		return err
	}

	if err := tx.Commit(); err != nil {
		if rollbackErr := storage.RenameOwnerDir(user, postType, newOwner, oldOwner); rollbackErr != nil {
			return errors.Join(err, rollbackErr)
		}
		return err
	}

	return nil
}

func (server *RakerServer) migrateHistoriesProgressively(
	ctx context.Context,
	user db.User,
	postType db.PostType,
	oldOwner, newOwner string,
	histories []db.History,
) error {
	storage := server.storage()
	for _, history := range histories {
		if err := server.migrateSingleHistory(ctx, storage, user, postType, oldOwner, newOwner, history); err != nil {
			return err
		}
	}

	if err := storage.RemoveEmptyOwnerDir(user, postType, oldOwner); err != nil {
		log.Warnf("failed to remove empty directory for %s/%s/%s: %v", user.Username, postType, oldOwner, err)
	}

	return nil
}

func (server *RakerServer) migrateSingleHistory(
	ctx context.Context,
	storage *storageHandler,
	user db.User,
	postType db.PostType,
	oldOwner, newOwner string,
	history db.History,
) error {
	tx, err := server.DBConnection.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()

	qtx := server.DBClient.WithTx(tx)
	if _, err := qtx.HistoryUpdatePostOwner(ctx, db.HistoryUpdatePostOwnerParams{
		NewOwner: newOwner,
		PostType: postType,
		OldOwner: oldOwner,
		Post:     history.Post,
		Username: user.Username,
	}); err != nil {
		return err
	}

	movedFiles, err := storage.MoveFiles(user, postType, oldOwner, newOwner, history.Files)
	if err != nil {
		return err
	}

	if err := tx.Commit(); err != nil {
		if rollbackErr := storage.RollbackMovedFiles(user, postType, oldOwner, newOwner, movedFiles); rollbackErr != nil {
			return errors.Join(err, rollbackErr)
		}
		return err
	}

	return nil
}
