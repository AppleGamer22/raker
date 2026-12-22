package handlers

import (
	"context"
	"testing"
	"time"

	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/stretchr/testify/assert"
)

func TestScrapeInstagramDemoCategories(t *testing.T) {
	baseTime := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	cached := db.History{
		Username:   "alice",
		PostType:   db.PostTypeInstagram,
		PostOwner:  "bob_ig",
		Post:       "post1",
		PostDate:   baseTime,
		Files:      []string{"a.jpg"},
		Categories: []string{"cats", "dogs"},
	}

	t.Run("DemoStripsCategories", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		mock.ExpectQuery("-- name: HistoryGet").
			WithArgs(db.PostTypeInstagram, "post1", "alice").
			WillReturnRows(newHistoryRows(cached))

		response, err := server.ScrapeInstagram(ctx, &v1.UnaryScrapeRequest{Post: "post1", Demo: true})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, []string{}, response.GetCategories())
	})

	t.Run("WithoutDemoKeepsStoredCategories", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		mock.ExpectQuery("-- name: HistoryGet").
			WithArgs(db.PostTypeInstagram, "post1", "alice").
			WillReturnRows(newHistoryRows(cached))

		response, err := server.ScrapeInstagram(ctx, &v1.UnaryScrapeRequest{Post: "post1"})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, []string{"cats", "dogs"}, response.GetCategories())
	})
}

func TestScrapeTikTokDemoCategories(t *testing.T) {
	baseTime := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	cached := db.History{
		Username:   "alice",
		PostType:   db.PostTypeTiktok,
		PostOwner:  "bob_tt",
		Post:       "post1",
		PostDate:   baseTime,
		Files:      []string{"a.mp4"},
		Categories: []string{"secret"},
	}

	t.Run("DemoStripsCategories", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		mock.ExpectQuery("-- name: HistoryGet").
			WithArgs(db.PostTypeTiktok, "post1", "alice").
			WillReturnRows(newHistoryRows(cached))

		response, err := server.ScrapeTikTok(ctx, &v1.BinaryScrapeRequest{Owner: "bob_tt", Post: "post1", Demo: true})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, []string{}, response.GetCategories())
	})

	t.Run("WithoutDemoKeepsStoredCategories", func(t *testing.T) {
		server, mock, cleanup := newMockServer(t, t.TempDir())
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{Username: "alice"})
		mock.ExpectQuery("-- name: HistoryGet").
			WithArgs(db.PostTypeTiktok, "post1", "alice").
			WillReturnRows(newHistoryRows(cached))

		response, err := server.ScrapeTikTok(ctx, &v1.BinaryScrapeRequest{Owner: "bob_tt", Post: "post1"})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
		assert.Equal(t, []string{"secret"}, response.GetCategories())
	})
}
