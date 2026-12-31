package handlers

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"connectrpc.com/connect"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/lib/pq"
	"github.com/stretchr/testify/assert"
)

var historyColumns = []string{
	"username",
	"post_type",
	"post_owner",
	"post",
	"post_date",
	"files",
	"categories",
	"incognito",
	"coordinates",
}

func addHistoryRow(rows *sqlmock.Rows, h db.History) *sqlmock.Rows {
	filesVal, _ := pq.Array(h.Files).Value()
	catsVal, _ := pq.Array(h.Categories).Value()
	return rows.AddRow(
		h.Username,
		string(h.PostType),
		h.PostOwner,
		h.Post,
		h.PostDate,
		filesVal,
		catsVal,
		h.Incognito,
		nil,
	)
}

func newHistoryRows(items ...db.History) *sqlmock.Rows {
	rows := sqlmock.NewRows(historyColumns)
	for _, item := range items {
		addHistoryRow(rows, item)
	}
	return rows
}

func writeTestFile(t *testing.T, root, username string, postType db.PostType, owner, fileName, content string) {
	t.Helper()
	fullPath := filepath.Join(root, username, string(postType), owner, fileName)
	if err := os.MkdirAll(filepath.Dir(fullPath), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", fullPath, err)
	}
	if err := os.WriteFile(fullPath, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", fullPath, err)
	}
}

func fileExists(root, username string, postType db.PostType, owner, fileName string) bool {
	_, err := os.Stat(filepath.Join(root, username, string(postType), owner, fileName))
	return err == nil
}

func dirExists(root, username string, postType db.PostType, owner string) bool {
	info, err := os.Stat(filepath.Join(root, username, string(postType), owner))
	return err == nil && info.IsDir()
}

func strPtrOpt(s string) *string {
	return &s
}

func newMockServer(t *testing.T, root string) (*RakerServer, sqlmock.Sqlmock, func()) {
	t.Helper()
	sqlDB, mock, err := sqlmock.New()
	if err != nil {
		t.Fatalf("sqlmock.New: %v", err)
	}
	server := &RakerServer{
		DBConnection:   sqlDB,
		DBClient:       db.New(sqlDB),
		storageHandler: &storageHandler{root: root},
	}
	return server, mock, func() { _ = sqlDB.Close() }
}

func TestRenamePostOwner(t *testing.T) {
	baseUser := db.User{Username: "alice"}
	baseTime := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)

	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.RenamePostOwner(context.Background(), &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_user",
			NewOwner:  "new_user",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("ValidationErrors", func(t *testing.T) {
		server := &RakerServer{}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		cases := []*v1.RenamePostOwnerRequest{
			{Type: v1.PostType(999), OldOwner: "a", NewOwner: "b", UpdateAll: true},
			{Type: v1.PostType_Instagram, OldOwner: "", NewOwner: "b", UpdateAll: true},
			{Type: v1.PostType_Instagram, OldOwner: "a", NewOwner: "   ", UpdateAll: true},
			{Type: v1.PostType_Instagram, OldOwner: "../a", NewOwner: "b", UpdateAll: true},
			{Type: v1.PostType_Instagram, OldOwner: "a", NewOwner: "b/c", UpdateAll: true},
			{Type: v1.PostType_Instagram, OldOwner: "a", NewOwner: "..", UpdateAll: true},
			{Type: v1.PostType_Instagram, OldOwner: "a", NewOwner: "b", UpdateAll: false},
		}

		for _, req := range cases {
			_, err := server.RenamePostOwner(ctx, req)
			if assert.Error(t, err) {
				assert.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
			}
		}
	})

	t.Run("NoOpWhenOwnerUnchanged", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "same_owner",
			NewOwner:  "same_owner",
			UpdateAll: true,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("UpdateAllNewOwnerRenamesFolder", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		p1 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "old_owner",
			Post:      "p1",
			PostDate:  baseTime,
			Files:     []string{"p1_1.jpg", "p1_2.jpg"},
		}
		p2 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "old_owner",
			Post:      "p2",
			PostDate:  baseTime.Add(time.Hour),
			Files:     []string{"p2_1.jpg"},
		}

		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1_1.jpg", "data1")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1_2.jpg", "data2")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p2_1.jpg", "data3")

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows(p1, p2))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("instagram", "new_owner", "alice").
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(0)))

		mock.ExpectBegin()
		mock.ExpectExec("-- name: HistoryUpdateOwner").
			WithArgs("new_owner", "instagram", "old_owner", "alice").
			WillReturnResult(sqlmock.NewResult(0, 2))
		mock.ExpectCommit()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "old_owner"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "p1_1.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "p1_2.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "p2_1.jpg"))
	})

	t.Run("UpdateAllNewOwnerCommitFailureRollsBackFolderRename", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		p1 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "old_owner",
			Post:      "p1",
			PostDate:  baseTime,
			Files:     []string{"p1_1.jpg"},
		}
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1_1.jpg", "data1")

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows(p1))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("instagram", "new_owner", "alice").
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(0)))

		mock.ExpectBegin()
		mock.ExpectExec("-- name: HistoryUpdateOwner").
			WithArgs("new_owner", "instagram", "old_owner", "alice").
			WillReturnResult(sqlmock.NewResult(0, 1))
		mock.ExpectCommit().WillReturnError(errors.New("commit failed"))

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "p1_1.jpg"))
		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "new_owner"))
	})

	t.Run("UpdateAllExistingOwnerProgressivelyMovesPerRow", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		p1 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeThreads,
			PostOwner: "old_owner",
			Post:      "p1",
			PostDate:  baseTime,
			Files:     []string{"p1_1.jpg", "p1_2.jpg"},
		}
		p2 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeThreads,
			PostOwner: "old_owner",
			Post:      "p2",
			PostDate:  baseTime.Add(time.Hour),
			Files:     []string{"p2_1.jpg"},
		}

		writeTestFile(t, root, "alice", db.PostTypeThreads, "old_owner", "p1_1.jpg", "data1")
		writeTestFile(t, root, "alice", db.PostTypeThreads, "old_owner", "p1_2.jpg", "data2")
		writeTestFile(t, root, "alice", db.PostTypeThreads, "old_owner", "p2_1.jpg", "data3")
		writeTestFile(t, root, "alice", db.PostTypeThreads, "existing_owner", "p0_1.jpg", "existing")

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("threads", "old_owner", "alice").
			WillReturnRows(newHistoryRows(p1, p2))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("threads", "existing_owner", "alice").
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(1)))

		p1Updated := p1
		p1Updated.PostOwner = "existing_owner"
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("existing_owner", "threads", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1Updated))
		mock.ExpectCommit()

		p2Updated := p2
		p2Updated.PostOwner = "existing_owner"
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("existing_owner", "threads", "old_owner", "p2", "alice").
			WillReturnRows(newHistoryRows(p2Updated))
		mock.ExpectCommit()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Threads,
			OldOwner:  "old_owner",
			NewOwner:  "existing_owner",
			UpdateAll: true,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.False(t, dirExists(root, "alice", db.PostTypeThreads, "old_owner"))
		assert.True(t, fileExists(root, "alice", db.PostTypeThreads, "existing_owner", "p0_1.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeThreads, "existing_owner", "p1_1.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeThreads, "existing_owner", "p1_2.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeThreads, "existing_owner", "p2_1.jpg"))
	})

	t.Run("UpdateAllExistingOwnerPartialFailureCouplesEachRowAndRollsBackFailedRow", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		p1 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "old_owner",
			Post:      "p1",
			PostDate:  baseTime,
			Files:     []string{"p1.jpg"},
		}
		p2 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "old_owner",
			Post:      "p2",
			PostDate:  baseTime.Add(time.Hour),
			Files:     []string{"p2_ok.jpg", "conflict.jpg"},
		}
		p3 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "old_owner",
			Post:      "p3",
			PostDate:  baseTime.Add(2 * time.Hour),
			Files:     []string{"p3.jpg"},
		}

		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1.jpg", "p1-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p2_ok.jpg", "p2-ok-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "conflict.jpg", "old-conflict")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p3.jpg", "p3-data")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "existing_owner", "conflict.jpg", "existing-conflict")

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows(p1, p2, p3))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("instagram", "existing_owner", "alice").
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(1)))

		// p1 succeeds and commits.
		p1Updated := p1
		p1Updated.PostOwner = "existing_owner"
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("existing_owner", "instagram", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1Updated))
		mock.ExpectCommit()

		// p2 updates inside tx, hits conflict.jpg on disk, and rolls back (p3 is never queried/updated).
		p2Updated := p2
		p2Updated.PostOwner = "existing_owner"
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("existing_owner", "instagram", "old_owner", "p2", "alice").
			WillReturnRows(newHistoryRows(p2Updated))
		mock.ExpectRollback()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "existing_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())

		// p1 files moved and committed.
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "existing_owner", "p1.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "p1.jpg"))

		// p2 rolled back p2_ok.jpg and preserved existing_owner/conflict.jpg.
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "p2_ok.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "existing_owner", "p2_ok.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "conflict.jpg"))
		existingData, readErr := os.ReadFile(filepath.Join(root, "alice", string(db.PostTypeInstagram), "existing_owner", "conflict.jpg"))
		assert.NoError(t, readErr)
		assert.Equal(t, "existing-conflict", string(existingData))

		// p3 untouched.
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "p3.jpg"))
	})

	t.Run("SinglePostNotFound", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("tiktok", "old_owner", "missing", "alice").
			WillReturnError(sql.ErrNoRows)

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_TikTok,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			Post:      strPtrOpt("missing"),
			UpdateAll: false,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeNotFound, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("SinglePostRenameMovesOnlyTargetPostFiles", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		p1 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeTiktok,
			PostOwner: "old_owner",
			Post:      "p1",
			PostDate:  baseTime,
			Files:     []string{"p1.mp4", "p1_cover.jpeg"},
		}
		writeTestFile(t, root, "alice", db.PostTypeTiktok, "old_owner", "p1.mp4", "v1")
		writeTestFile(t, root, "alice", db.PostTypeTiktok, "old_owner", "p1_cover.jpeg", "c1")
		writeTestFile(t, root, "alice", db.PostTypeTiktok, "old_owner", "p2.mp4", "v2")

		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("tiktok", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1))

		p1Updated := p1
		p1Updated.PostOwner = "new_owner"
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("new_owner", "tiktok", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1Updated))
		mock.ExpectCommit()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_TikTok,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			Post:      strPtrOpt("p1"),
			UpdateAll: false,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.True(t, fileExists(root, "alice", db.PostTypeTiktok, "new_owner", "p1.mp4"))
		assert.True(t, fileExists(root, "alice", db.PostTypeTiktok, "new_owner", "p1_cover.jpeg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeTiktok, "old_owner", "p1.mp4"))
		assert.True(t, fileExists(root, "alice", db.PostTypeTiktok, "old_owner", "p2.mp4"))
	})

	t.Run("MissingDatabaseConnection", func(t *testing.T) {
		server := &RakerServer{}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
	})

	t.Run("UpdateAllOwnerQueryFails", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnError(errors.New("db down"))

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("UpdateAllNoPostsFound", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows())

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeNotFound, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("UpdateAllCountQueryFails", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows(db.History{Username: "alice", PostType: db.PostTypeInstagram, PostOwner: "old_owner", Post: "p1", PostDate: baseTime}))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("instagram", "new_owner", "alice").
			WillReturnError(errors.New("db down"))

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("UpdateAllOwnerDirStatFails", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		// A file where the user's storage directory should be makes os.Stat fail with ENOTDIR.
		if err := os.WriteFile(filepath.Join(root, "alice"), []byte("not a dir"), 0o644); err != nil {
			t.Fatalf("write blocking file: %v", err)
		}

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows(db.History{Username: "alice", PostType: db.PostTypeInstagram, PostOwner: "old_owner", Post: "p1", PostDate: baseTime}))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("instagram", "new_owner", "alice").
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(0)))

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("UpdateAllUpdateOwnerExecFails", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1_1.jpg", "data1")

		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows(db.History{
				Username:  "alice",
				PostType:  db.PostTypeInstagram,
				PostOwner: "old_owner",
				Post:      "p1",
				PostDate:  baseTime,
				Files:     []string{"p1_1.jpg"},
			}))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("instagram", "new_owner", "alice").
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(0)))

		mock.ExpectBegin()
		mock.ExpectExec("-- name: HistoryUpdateOwner").
			WithArgs("new_owner", "instagram", "old_owner", "alice").
			WillReturnError(errors.New("update failed"))
		mock.ExpectRollback()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "old_owner", "p1_1.jpg"))
		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "new_owner"))
	})

	t.Run("UpdateAllDirExistsOnDiskWithZeroRowsMigratesPerRow", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		p1 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeInstagram,
			PostOwner: "old_owner",
			Post:      "p1",
			PostDate:  baseTime,
			Files:     []string{"p1_1.jpg"},
		}

		writeTestFile(t, root, "alice", db.PostTypeInstagram, "old_owner", "p1_1.jpg", "data1")
		writeTestFile(t, root, "alice", db.PostTypeInstagram, "new_owner", "existing.jpg", "existing")

		// No rows under the new owner in the DB, but the folder already exists on disk:
		// a plain folder rename would clobber it, so rows must migrate one by one.
		mock.ExpectQuery("-- name: HistoriesByOwner").
			WithArgs("instagram", "old_owner", "alice").
			WillReturnRows(newHistoryRows(p1))
		mock.ExpectQuery("-- name: HistoryCountByOwner").
			WithArgs("instagram", "new_owner", "alice").
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(0)))

		p1Updated := p1
		p1Updated.PostOwner = "new_owner"
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("new_owner", "instagram", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1Updated))
		mock.ExpectCommit()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			UpdateAll: true,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.False(t, dirExists(root, "alice", db.PostTypeInstagram, "old_owner"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "existing.jpg"))
		assert.True(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "p1_1.jpg"))
	})

	t.Run("SinglePostQueryFails", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("tiktok", "old_owner", "p1", "alice").
			WillReturnError(errors.New("db down"))

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_TikTok,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			Post:      strPtrOpt("p1"),
			UpdateAll: false,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("SinglePostUpdateFails", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		writeTestFile(t, root, "alice", db.PostTypeTiktok, "old_owner", "p1.mp4", "v1")

		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("tiktok", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(db.History{
				Username:  "alice",
				PostType:  db.PostTypeTiktok,
				PostOwner: "old_owner",
				Post:      "p1",
				PostDate:  baseTime,
				Files:     []string{"p1.mp4"},
			}))
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("new_owner", "tiktok", "old_owner", "p1", "alice").
			WillReturnError(errors.New("update failed"))
		mock.ExpectRollback()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_TikTok,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			Post:      strPtrOpt("p1"),
			UpdateAll: false,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.True(t, fileExists(root, "alice", db.PostTypeTiktok, "old_owner", "p1.mp4"))
		assert.False(t, fileExists(root, "alice", db.PostTypeTiktok, "new_owner", "p1.mp4"))
	})

	t.Run("SinglePostMissingFileOnDiskFailsAndRollsBack", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		// The DB row references a file that no longer exists on disk.
		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("instagram", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(db.History{
				Username:  "alice",
				PostType:  db.PostTypeInstagram,
				PostOwner: "old_owner",
				Post:      "p1",
				PostDate:  baseTime,
				Files:     []string{"ghost.jpg"},
			}))
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("new_owner", "instagram", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(db.History{
				Username:  "alice",
				PostType:  db.PostTypeInstagram,
				PostOwner: "new_owner",
				Post:      "p1",
				PostDate:  baseTime,
				Files:     []string{"ghost.jpg"},
			}))
		mock.ExpectRollback()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Instagram,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			Post:      strPtrOpt("p1"),
			UpdateAll: false,
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.False(t, fileExists(root, "alice", db.PostTypeInstagram, "new_owner", "ghost.jpg"))
	})

	t.Run("TrimsOwnerWhitespace", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		writeTestFile(t, root, "alice", db.PostTypeSnapchat, "old_owner", "p1.jpg", "img")

		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("snapchat", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(db.History{
				Username:  "alice",
				PostType:  db.PostTypeSnapchat,
				PostOwner: "old_owner",
				Post:      "p1",
				PostDate:  baseTime,
				Files:     []string{"p1.jpg"},
			}))
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("new_owner", "snapchat", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(db.History{
				Username:  "alice",
				PostType:  db.PostTypeSnapchat,
				PostOwner: "new_owner",
				Post:      "p1",
				PostDate:  baseTime,
				Files:     []string{"p1.jpg"},
			}))
		mock.ExpectCommit()

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_Snapchat,
			OldOwner:  "  old_owner  ",
			NewOwner:  " new_owner ",
			Post:      strPtrOpt("p1"),
			UpdateAll: false,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())

		assert.True(t, fileExists(root, "alice", db.PostTypeSnapchat, "new_owner", "p1.jpg"))
		assert.False(t, dirExists(root, "alice", db.PostTypeSnapchat, "old_owner"))
	})

	t.Run("SinglePostRenameRemovesEmptyOldDirAndRollsBackOnCommitFailure", func(t *testing.T) {
		root := t.TempDir()
		server, mock, cleanup := newMockServer(t, root)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		p1 := db.History{
			Username:  "alice",
			PostType:  db.PostTypeVsco,
			PostOwner: "old_owner",
			Post:      "p1",
			PostDate:  baseTime,
			Files:     []string{"p1.jpg"},
		}
		writeTestFile(t, root, "alice", db.PostTypeVsco, "old_owner", "p1.jpg", "img")

		// First attempt fails commit -> files rolled back to old_owner
		p1Updated := p1
		p1Updated.PostOwner = "new_owner"
		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("vsco", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1))
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("new_owner", "vsco", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1Updated))
		mock.ExpectCommit().WillReturnError(errors.New("commit failed"))

		_, err := server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_VSCO,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			Post:      strPtrOpt("p1"),
			UpdateAll: false,
		})
		assert.Error(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.True(t, fileExists(root, "alice", db.PostTypeVsco, "old_owner", "p1.jpg"))
		assert.False(t, fileExists(root, "alice", db.PostTypeVsco, "new_owner", "p1.jpg"))

		// Second attempt succeeds -> old_owner dir removed
		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("vsco", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1))
		mock.ExpectBegin()
		mock.ExpectQuery("-- name: HistoryUpdatePostOwner").
			WithArgs("new_owner", "vsco", "old_owner", "p1", "alice").
			WillReturnRows(newHistoryRows(p1Updated))
		mock.ExpectCommit()

		_, err = server.RenamePostOwner(ctx, &v1.RenamePostOwnerRequest{
			Type:      v1.PostType_VSCO,
			OldOwner:  "old_owner",
			NewOwner:  "new_owner",
			Post:      strPtrOpt("p1"),
			UpdateAll: false,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.False(t, dirExists(root, "alice", db.PostTypeVsco, "old_owner"))
		assert.True(t, fileExists(root, "alice", db.PostTypeVsco, "new_owner", "p1.jpg"))
	})
}

func TestGetHistory(t *testing.T) {
	baseTime := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	stored := db.History{
		Username:   "alice",
		PostType:   db.PostTypeInstagram,
		PostOwner:  "bob_ig",
		Post:       "post1",
		PostDate:   baseTime,
		Files:      []string{"a.jpg"},
		Categories: []string{"cats", "dogs"},
	}

	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.GetHistory(context.Background(), &v1.GetHistoryRequest{
			Type: v1.PostType_Instagram, Owner: "bob_ig", Post: "post1",
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("InvalidPostType", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})

		_, err := server.GetHistory(ctx, &v1.GetHistoryRequest{
			Type: v1.PostType(999), Owner: "bob_ig", Post: "post1",
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("NotFound", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("instagram", "bob_ig", "post1", "alice").
			WillReturnError(sql.ErrNoRows)

		_, err := server.GetHistory(ctx, &v1.GetHistoryRequest{
			Type: v1.PostType_Instagram, Owner: "bob_ig", Post: "post1",
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeNotFound, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("DemoStripsCategories", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("instagram", "bob_ig", "post1", "alice").
			WillReturnRows(newHistoryRows(stored))

		response, err := server.GetHistory(ctx, &v1.GetHistoryRequest{
			Type: v1.PostType_Instagram, Owner: "bob_ig", Post: "post1", Demo: true,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, []string{}, response.GetCategories())
		assert.Equal(t, []string{"a.jpg"}, response.GetFiles())
	})

	t.Run("WithoutDemoKeepsCategories", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		mock.ExpectQuery("-- name: HistoryGetByOwner").
			WithArgs("instagram", "bob_ig", "post1", "alice").
			WillReturnRows(newHistoryRows(stored))

		response, err := server.GetHistory(ctx, &v1.GetHistoryRequest{
			Type: v1.PostType_Instagram, Owner: "bob_ig", Post: "post1",
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, []string{"cats", "dogs"}, response.GetCategories())
	})
}

func TestSearchHistory(t *testing.T) {
	baseUser := db.User{
		Username:   "alice",
		Categories: []string{"cats", "dogs"},
	}
	baseTime := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)

	t.Run("Unauthenticated", func(t *testing.T) {
		server := &RakerServer{}
		_, err := server.SearchHistory(context.Background(), &v1.HistoryRequest{PageSize: 30})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("DemoFlagReachesTheDatabaseQueries", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		// The demo request carries no category filter; the demo flag must reach the queries so
		// that the categories predicate is bypassed and all histories are returned, while the
		// response itself strips categories.
		mock.ExpectQuery("-- name: HistoryCount").
			WithArgs(
				pq.Array([]db.PostType{db.PostTypeInstagram}), // post types
				true,                               // demo
				false,                              // exclusive
				nil,                                // categories (empty request)
				pq.Array([]string{"cats", "dogs"}), // user categories
				nil,                                // owners
				nil,                                // from date
				nil,                                // to date
				"alice",                            // username
				false,                              // only with coordinates
				false,                              // only video
			).
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(2)))

		hiddenPost := db.History{
			Username:   "alice",
			PostType:   db.PostTypeInstagram,
			PostOwner:  "bob_ig",
			Post:       "ig-post-9",
			PostDate:   baseTime,
			Categories: []string{"secret"},
		}
		mock.ExpectQuery("-- name: HistoryGetPage").
			WithArgs(
				pq.Array([]db.PostType{db.PostTypeInstagram}), // post types
				true,                               // demo
				false,                              // exclusive
				nil,                                // categories (empty request)
				pq.Array([]string{"cats", "dogs"}), // user categories
				nil,                                // owners
				nil,                                // from date
				nil,                                // to date
				"alice",                            // username
				false,                              // only with coordinates
				false,                              // only video
				int64(0),                           // page offset
				int64(30),                          // page size
			).
			WillReturnRows(newHistoryRows(hiddenPost))

		response, err := server.SearchHistory(ctx, &v1.HistoryRequest{
			Types:    []v1.PostType{v1.PostType_Instagram},
			Page:     1,
			PageSize: 30,
			Demo:     true,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, int64(2), response.GetTotalCount())
		assert.Len(t, response.GetHistories(), 1)
		assert.Equal(t, []string{}, response.GetHistories()[0].GetCategories())
	})

	t.Run("WithoutDemoFlagTheQueriesReceiveFalse", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		mock.ExpectQuery("-- name: HistoryCount").
			WithArgs(
				pq.Array([]db.PostType{db.PostTypeInstagram}), // post types
				false,                              // demo
				false,                              // exclusive
				pq.Array([]string{"cats"}),         // categories
				pq.Array([]string{"cats", "dogs"}), // user categories
				nil,                                // owners
				nil,                                // from date
				nil,                                // to date
				"alice",                            // username
				false,                              // only with coordinates
				false,                              // only video
			).
			WillReturnRows(sqlmock.NewRows([]string{"count"}).AddRow(int64(1)))

		visiblePost := db.History{
			Username:   "alice",
			PostType:   db.PostTypeInstagram,
			PostOwner:  "bob_ig",
			Post:       "ig-post-1",
			PostDate:   baseTime,
			Categories: []string{"cats"},
		}
		mock.ExpectQuery("-- name: HistoryGetPage").
			WithArgs(
				pq.Array([]db.PostType{db.PostTypeInstagram}), // post types
				false,                              // demo
				false,                              // exclusive
				pq.Array([]string{"cats"}),         // categories
				pq.Array([]string{"cats", "dogs"}), // user categories
				nil,                                // owners
				nil,                                // from date
				nil,                                // to date
				"alice",                            // username
				false,                              // only with coordinates
				false,                              // only video
				int64(0),                           // page offset
				int64(30),                          // page size
			).
			WillReturnRows(newHistoryRows(visiblePost))

		response, err := server.SearchHistory(ctx, &v1.HistoryRequest{
			Types:      []v1.PostType{v1.PostType_Instagram},
			Categories: []string{"cats"},
			Page:       1,
			PageSize:   30,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, int64(1), response.GetTotalCount())
		assert.Len(t, response.GetHistories(), 1)
		assert.Equal(t, []string{"cats"}, response.GetHistories()[0].GetCategories())
	})
}

func TestSearchHistoryOwners(t *testing.T) {
	baseUser := db.User{
		Username:   "alice",
		Categories: []string{"cats", "dogs"},
	}

	t.Run("DemoFlagReachesTheDatabaseQuery", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		mock.ExpectQuery("-- name: HistoryOwners").
			WithArgs(
				pq.Array([]db.PostType{db.PostTypeInstagram}), // post types
				true,                               // demo
				false,                              // exclusive
				nil,                                // categories (empty request)
				pq.Array([]string{"cats", "dogs"}), // user categories
				"bob",                              // owner search term
				nil,                                // from date
				nil,                                // to date
				"alice",                            // username
				false,                              // only with coordinates
				false,                              // only video
			).
			WillReturnRows(sqlmock.NewRows([]string{"post_owner", "post_type"}).AddRow("bob_ig", "instagram"))

		response, err := server.SearchHistoryOwners(ctx, &v1.HistoryOwnersRequest{
			Types: []v1.PostType{v1.PostType_Instagram},
			Owner: "bob",
			Demo:  true,
		})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Len(t, response.GetOwners(), 1)
		assert.Equal(t, "bob_ig", response.GetOwners()[0].GetOwner())
	})
}
