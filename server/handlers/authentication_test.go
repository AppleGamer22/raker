package handlers

import (
	"context"
	"database/sql"
	"errors"
	"testing"

	"connectrpc.com/connect"
	"github.com/AppleGamer22/raker/server/authenticator"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/stretchr/testify/assert"
)

type mockDBTX struct {
	execCalls []execCall
	execErr   error
}

type execCall struct {
	query string
	args  []interface{}
}

func (m *mockDBTX) ExecContext(_ context.Context, query string, args ...interface{}) (sql.Result, error) {
	m.execCalls = append(m.execCalls, execCall{query: query, args: args})
	return nil, m.execErr
}

func (m *mockDBTX) PrepareContext(context.Context, string) (*sql.Stmt, error) {
	return nil, errors.New("not implemented")
}

func (m *mockDBTX) QueryContext(context.Context, string, ...interface{}) (*sql.Rows, error) {
	return nil, errors.New("not implemented")
}

func (m *mockDBTX) QueryRowContext(context.Context, string, ...interface{}) *sql.Row {
	return nil
}

func strPtr(s string) *string {
	return &s
}

func TestEditUserCredentials(t *testing.T) {
	baseUser := db.User{
		Username:             "alice",
		PasswordHash:         "existing-hash",
		InstagramSessionID:   "ig-sess",
		InstagramUserID:      "ig-uid",
		TiktokSessionID:      "tt-sess",
		TiktokSessionIDGuard: "tt-guard",
		ThreadsSessionID:     "th-sess",
		ThreadsUserID:        "th-uid",
	}

	t.Run("Unauthenticated", func(t *testing.T) {
		mockDB := &mockDBTX{}
		server := &RakerServer{DBClient: db.New(mockDB)}

		_, err := server.EditUserCredentials(context.Background(), &v1.EditUserCredentialsRequest{})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
		assert.Empty(t, mockDB.execCalls)
	})

	t.Run("NoOpWhenEmptyOrNil", func(t *testing.T) {
		mockDB := &mockDBTX{}
		server := &RakerServer{DBClient: db.New(mockDB)}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		_, err := server.EditUserCredentials(ctx, &v1.EditUserCredentialsRequest{
			Password:             strPtr(""),
			InstagramSessionId:   strPtr(""),
			InstagramUserId:      strPtr(""),
			ThreadsSessionId:     strPtr(""),
			ThreadsUserId:        strPtr(""),
			TiktokSessionId:      strPtr(""),
			TiktokSessionIdGuard: strPtr(""),
		})
		assert.NoError(t, err)
		assert.Empty(t, mockDB.execCalls)
	})

	t.Run("UpdateThreadsAndTikTokPreservingExisting", func(t *testing.T) {
		mockDB := &mockDBTX{}
		server := &RakerServer{DBClient: db.New(mockDB)}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		_, err := server.EditUserCredentials(ctx, &v1.EditUserCredentialsRequest{
			ThreadsSessionId:     strPtr("new-th-sess"),
			ThreadsUserId:        strPtr("new-th-uid"),
			TiktokSessionId:      strPtr("new-tt-sess"),
			TiktokSessionIdGuard: strPtr("new-tt-guard"),
		})
		if !assert.NoError(t, err) || !assert.Len(t, mockDB.execCalls, 1) {
			return
		}

		args := mockDB.execCalls[0].args
		if !assert.Len(t, args, 8) {
			return
		}
		assert.Equal(t, "existing-hash", args[0])
		assert.Equal(t, "ig-sess", args[1])
		assert.Equal(t, "ig-uid", args[2])
		assert.Equal(t, "new-tt-sess", args[3])
		assert.Equal(t, "new-tt-guard", args[4])
		assert.Equal(t, "new-th-sess", args[5])
		assert.Equal(t, "new-th-uid", args[6])
		assert.Equal(t, "alice", args[7])
	})

	t.Run("UpdateAllIncludingPassword", func(t *testing.T) {
		mockDB := &mockDBTX{}
		server := &RakerServer{DBClient: db.New(mockDB)}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		_, err := server.EditUserCredentials(ctx, &v1.EditUserCredentialsRequest{
			Password:             strPtr("new-secret-pass"),
			InstagramSessionId:   strPtr("new-ig-sess"),
			InstagramUserId:      strPtr("new-ig-uid"),
			ThreadsSessionId:     strPtr("new-th-sess"),
			ThreadsUserId:        strPtr("new-th-uid"),
			TiktokSessionId:      strPtr("new-tt-sess"),
			TiktokSessionIdGuard: strPtr("new-tt-guard"),
		})
		if !assert.NoError(t, err) || !assert.Len(t, mockDB.execCalls, 1) {
			return
		}

		args := mockDB.execCalls[0].args
		if !assert.Len(t, args, 8) {
			return
		}
		hashed, ok := args[0].(string)
		if assert.True(t, ok) {
			assert.NotEqual(t, "existing-hash", hashed)
			assert.NoError(t, authenticator.Compare(hashed, "new-secret-pass"))
		}
		assert.Equal(t, "new-ig-sess", args[1])
		assert.Equal(t, "new-ig-uid", args[2])
		assert.Equal(t, "new-tt-sess", args[3])
		assert.Equal(t, "new-tt-guard", args[4])
		assert.Equal(t, "new-th-sess", args[5])
		assert.Equal(t, "new-th-uid", args[6])
		assert.Equal(t, "alice", args[7])
	})

	t.Run("DBErrorReturnsInternal", func(t *testing.T) {
		mockDB := &mockDBTX{execErr: errors.New("db down")}
		server := &RakerServer{DBClient: db.New(mockDB)}
		ctx := context.WithValue(context.Background(), authenticatedUserKey, baseUser)

		_, err := server.EditUserCredentials(ctx, &v1.EditUserCredentialsRequest{
			ThreadsSessionId: strPtr("new-th-sess"),
		})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeInternal, connect.CodeOf(err))
		}
	})
}
