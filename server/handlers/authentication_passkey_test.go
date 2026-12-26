package handlers

import (
	"bytes"
	"context"
	"database/sql/driver"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"connectrpc.com/connect"
	"connectrpc.com/validate"
	"github.com/AppleGamer22/raker/server/authenticator"
	v1connect "github.com/AppleGamer22/raker/server/buf/connect/raker/v1/v1connect"
	"github.com/AppleGamer22/raker/server/buf/proto/raker/v1/passkey"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/DATA-DOG/go-sqlmock"
	"github.com/descope/virtualwebauthn"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"github.com/lib/pq"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/known/emptypb"
)

const (
	testRPID        = "example.com"
	testRPOrigin    = "https://example.com"
	testDevRPID     = "dev.example.com"
	testDevRPOrigin = "https://dev.example.com"
	testJWTSecret   = "passkey-test-secret"
	testPasskeyName = "test laptop"
)

var (
	passkeyUserColumns = []string{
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

	passkeyRowColumns = []string{
		"id",
		"name",
		"user_id",
		"public_key",
		"attestation_type",
		"aaguid",
		"sign_count",
		"transports",
		"backup_eligible",
		"backup_state",
	}
)

func newPasskeyUserRows(users ...db.User) *sqlmock.Rows {
	rows := sqlmock.NewRows(passkeyUserColumns)
	for _, user := range users {
		categories, _ := pq.Array(user.Categories).Value()
		rows.AddRow(
			user.Username,
			user.PasswordHash,
			user.InstagramSessionID,
			user.InstagramUserID,
			string(user.Network),
			categories,
			user.TiktokSessionID,
			user.TiktokSessionIDGuard,
			user.ThreadsSessionID,
			user.ThreadsUserID,
			user.ID.String(),
		)
	}
	return rows
}

func newPasskeyRows(passkeys ...db.Passkey) *sqlmock.Rows {
	rows := sqlmock.NewRows(passkeyRowColumns)
	for _, passkeyRow := range passkeys {
		transports, _ := pq.Array(passkeyRow.Transports).Value()
		rows.AddRow(
			passkeyRow.ID,
			passkeyRow.Name,
			passkeyRow.UserID.String(),
			passkeyRow.PublicKey,
			passkeyRow.AttestationType,
			passkeyRow.Aaguid,
			passkeyRow.SignCount,
			transports,
			passkeyRow.BackupEligible,
			passkeyRow.BackupState,
		)
	}
	return rows
}

// argCapture is a sqlmock.Argument that records the driver value it is asked
// to match, so tests can assert what the handler wrote and replay those exact
// values as later query results.
type argCapture struct {
	value driver.Value
}

func (capture *argCapture) Match(value driver.Value) bool {
	capture.value = value
	return true
}

func newPasskeyTestServer(t *testing.T) (*RakerServer, sqlmock.Sqlmock, string, func()) {
	t.Helper()
	sqlDB, mock, err := sqlmock.New()
	require.NoError(t, err)

	webAuthnInstance, err := webauthn.New(&webauthn.Config{
		RPDisplayName:         "Raker",
		RPID:                  testRPID,
		RPOrigins:             []string{testRPOrigin},
		AttestationPreference: protocol.PreferNoAttestation,
		AuthenticatorSelection: protocol.AuthenticatorSelection{
			UserVerification:   protocol.VerificationRequired,
			ResidentKey:        protocol.ResidentKeyRequirementRequired,
			RequireResidentKey: protocol.ResidentKeyRequired(),
		},
		Timeouts: webauthn.TimeoutsConfig{
			Registration: webauthn.TimeoutConfig{
				Timeout: 5 * time.Minute,
				Enforce: true,
			},
			Login: webauthn.TimeoutConfig{
				Timeout: 5 * time.Minute,
				Enforce: true,
			},
		},
	})
	require.NoError(t, err)

	server := &RakerServer{
		Configuration: Configuration{
			RPID:         testRPID,
			RPOrigins:    []string{testRPOrigin},
			SecureCookie: false,
		},
		DBConnection:         sqlDB,
		DBClient:             db.New(sqlDB),
		Authenticator:        authenticator.New(testJWTSecret),
		WebAuthn:             webAuthnInstance,
		WebAuthnSessionStore: authenticator.NewSessionStore(),
	}

	rpcPath, handler := v1connect.NewRakerServerHandler(
		server,
		connect.WithRequestGate(server.NewAuthGate()),
		connect.WithInterceptors(validate.NewInterceptor()),
	)
	mux := http.NewServeMux()
	mux.Handle(rpcPath, handler)
	httpServer := httptest.NewServer(mux)

	cleanup := func() {
		httpServer.Close()
		_ = sqlDB.Close()
	}
	return server, mock, httpServer.URL, cleanup
}

// callRPC issues a connect unary request over raw HTTP so that response
// headers (e.g. Set-Cookie from ApproveSession) stay accessible.
func callRPC(t *testing.T, baseURL, procedure string, request proto.Message) (*http.Response, []byte) {
	t.Helper()
	return callRPCWithOrigin(t, baseURL, procedure, request, "")
}

func callRPCWithOrigin(t *testing.T, baseURL, procedure string, request proto.Message, origin string) (*http.Response, []byte) {
	t.Helper()
	body, err := protojson.Marshal(request)
	require.NoError(t, err)
	httpReq, err := http.NewRequest(http.MethodPost, baseURL+procedure, bytes.NewReader(body))
	require.NoError(t, err)
	httpReq.Header.Set("Content-Type", "application/json")
	if origin != "" {
		httpReq.Header.Set("Origin", origin)
	}
	resp, err := http.DefaultClient.Do(httpReq)
	require.NoError(t, err)
	defer resp.Body.Close()
	respBody, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	return resp, respBody
}

type connectErrorBody struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func requireConnectError(t *testing.T, resp *http.Response, body []byte, expected connect.Code) {
	t.Helper()
	require.NotEqual(t, http.StatusOK, resp.StatusCode, "expected an error response, got 200: %s", body)
	var parsed connectErrorBody
	require.NoError(t, json.Unmarshal(body, &parsed), "unexpected body: %s", body)
	assert.Equal(t, expected.String(), parsed.Code)
}

func assertCapturedBytes(t *testing.T, name string, captured argCapture, expected []byte) {
	t.Helper()
	value, ok := captured.value.([]byte)
	require.True(t, ok, "%s: expected []byte, got %T", name, captured.value)
	assert.Equal(t, expected, value, name)
}

func TestPasskeyRegistrationAndSignIn(t *testing.T) {
	server, mock, baseURL, cleanup := newPasskeyTestServer(t)
	defer cleanup()

	rp := virtualwebauthn.RelyingParty{Name: "Raker", ID: testRPID, Origin: testRPOrigin}
	virtualAuthenticator := virtualwebauthn.NewAuthenticator()
	credential := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)

	// BeginSignUp
	mock.ExpectQuery("-- name: UserGetByUsername").
		WithArgs("alice").
		WillReturnRows(newPasskeyUserRows())

	resp, body := callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignUp", &passkey.BeginSignUpRequest{Username: "alice"})
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	var beginSignUpRes passkey.BeginSignUpResponse
	require.NoError(t, protojson.Unmarshal(body, &beginSignUpRes))
	assert.NotEmpty(t, beginSignUpRes.SessionId)
	assert.NotEmpty(t, beginSignUpRes.OptionsJson)

	attestationOptions, err := virtualwebauthn.ParseAttestationOptions(beginSignUpRes.OptionsJson)
	require.NoError(t, err)
	assert.Equal(t, testRPID, attestationOptions.RelyingPartyID)
	assert.Equal(t, "alice", attestationOptions.UserName)
	assert.Equal(t, "alice", attestationOptions.UserDisplayName)
	assert.Len(t, attestationOptions.Challenge, 32)

	userID, err := uuid.FromBytes([]byte(attestationOptions.UserID))
	require.NoError(t, err)

	if _, tracked := server.WebAuthnSessionStore.Get(beginSignUpRes.SessionId); !tracked {
		t.Fatal("expected the webauthn registration session to be tracked")
	}

	// FinishSignUp
	attestationResponse := virtualwebauthn.CreateAttestationResponse(rp, virtualAuthenticator, credential, *attestationOptions)

	var capturedUserID argCapture
	capturedPasskeyArgs := make([]argCapture, 10)
	passkeyArgMatchers := make([]driver.Value, len(capturedPasskeyArgs))
	for i := range capturedPasskeyArgs {
		passkeyArgMatchers[i] = &capturedPasskeyArgs[i]
	}

	mock.ExpectBegin()
	mock.ExpectQuery("-- name: UserAdd").
		WithArgs(&capturedUserID, sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(newPasskeyUserRows(db.User{ID: userID, Username: "alice", Network: db.NetworkTypeInstagram}))
	mock.ExpectExec("-- name: UserCreatePasskey").
		WithArgs(passkeyArgMatchers...).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignUp", &passkey.FinishSignUpRequest{
		SessionId:    beginSignUpRes.SessionId,
		PasskeyName:  testPasskeyName,
		ResponseJson: attestationResponse,
	})
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	assert.NoError(t, mock.ExpectationsWereMet())

	assert.Equal(t, userID.String(), capturedUserID.value)
	assert.Equal(t, credential.ID, capturedPasskeyArgs[0].value)
	assert.Equal(t, userID.String(), capturedPasskeyArgs[1].value)
	assert.Equal(t, testPasskeyName, capturedPasskeyArgs[2].value)
	capturedPublicKey, ok := capturedPasskeyArgs[3].value.([]byte)
	require.True(t, ok, "public key arg should be []byte, got %T", capturedPasskeyArgs[3].value)
	assert.NotEmpty(t, capturedPublicKey)
	assert.NotEmpty(t, capturedPasskeyArgs[4].value, "attestation type")
	assertCapturedBytes(t, "aaguid", capturedPasskeyArgs[5], virtualAuthenticator.Aaguid[:])
	assert.Equal(t, int64(0), capturedPasskeyArgs[6].value)
	assert.False(t, capturedPasskeyArgs[8].value.(bool))
	assert.False(t, capturedPasskeyArgs[9].value.(bool))

	if _, tracked := server.WebAuthnSessionStore.Get(beginSignUpRes.SessionId); tracked {
		t.Fatal("expected the webauthn registration session to be deleted after FinishSignUp")
	}

	// BeginSignIn (discoverable)
	resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignIn", &passkey.BeginSignInRequest{})
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	var beginSignInRes passkey.BeginSignInResponse
	require.NoError(t, protojson.Unmarshal(body, &beginSignInRes))
	assert.NotEmpty(t, beginSignInRes.SessionId)

	assertionOptions, err := virtualwebauthn.ParseAssertionOptions(beginSignInRes.OptionsJson)
	require.NoError(t, err)
	assert.Equal(t, testRPID, assertionOptions.RelyingPartyID)
	assert.Empty(t, assertionOptions.AllowCredentials, "discoverable sign-in should not restrict credentials")

	// FinishSignIn
	virtualAuthenticator.Options.UserHandle = []byte(attestationOptions.UserID)
	assertionResponse := virtualwebauthn.CreateAssertionResponse(rp, virtualAuthenticator, credential, *assertionOptions)

	mock.ExpectQuery("-- name: UserGetByID").
		WithArgs(userID.String()).
		WillReturnRows(newPasskeyUserRows(db.User{ID: userID, Username: "alice", Network: db.NetworkTypeInstagram}))
	mock.ExpectQuery("-- name: UserGetPasskeysByID").
		WithArgs(userID.String()).
		WillReturnRows(newPasskeyRows(db.Passkey{
			ID:              credential.ID,
			Name:            testPasskeyName,
			UserID:          userID,
			PublicKey:       capturedPublicKey,
			AttestationType: capturedPasskeyArgs[4].value.(string),
			Aaguid:          capturedPasskeyArgs[5].value.([]byte),
			SignCount:       0,
			Transports:      []string{"internal"},
		}))
	mock.ExpectExec("-- name: PasskeyUpdateSignCount").
		WithArgs(credential.ID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignIn", &passkey.FinishSignInRequest{
		SessionId:    beginSignInRes.SessionId,
		ResponseJson: assertionResponse,
	})
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	assert.NoError(t, mock.ExpectationsWereMet())

	var jwtCookie *http.Cookie
	for _, cookie := range resp.Cookies() {
		if cookie.Name == "jwt" {
			jwtCookie = cookie
		}
	}
	require.NotNil(t, jwtCookie, "expected a jwt cookie after passkey sign-in")
	username, err := server.Authenticator.Parse(jwtCookie.Value)
	require.NoError(t, err)
	assert.Equal(t, "alice", username)

	// Second sign-in: the server should have incremented the stored sign
	// count to 1, and the authenticator must present a higher counter.
	credential.Counter = 2

	resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignIn", &passkey.BeginSignInRequest{})
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	require.NoError(t, protojson.Unmarshal(body, &beginSignInRes))

	assertionOptions, err = virtualwebauthn.ParseAssertionOptions(beginSignInRes.OptionsJson)
	require.NoError(t, err)
	assertionResponse = virtualwebauthn.CreateAssertionResponse(rp, virtualAuthenticator, credential, *assertionOptions)

	mock.ExpectQuery("-- name: UserGetByID").
		WithArgs(userID.String()).
		WillReturnRows(newPasskeyUserRows(db.User{ID: userID, Username: "alice", Network: db.NetworkTypeInstagram}))
	mock.ExpectQuery("-- name: UserGetPasskeysByID").
		WithArgs(userID.String()).
		WillReturnRows(newPasskeyRows(db.Passkey{
			ID:              credential.ID,
			Name:            testPasskeyName,
			UserID:          userID,
			PublicKey:       capturedPublicKey,
			AttestationType: capturedPasskeyArgs[4].value.(string),
			Aaguid:          capturedPasskeyArgs[5].value.([]byte),
			SignCount:       1,
			Transports:      []string{"internal"},
		}))
	mock.ExpectExec("-- name: PasskeyUpdateSignCount").
		WithArgs(credential.ID).
		WillReturnResult(sqlmock.NewResult(0, 1))

	resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignIn", &passkey.FinishSignInRequest{
		SessionId:    beginSignInRes.SessionId,
		ResponseJson: assertionResponse,
	})
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	assert.NoError(t, mock.ExpectationsWereMet())

	// A credential whose counter is behind the stored sign count is treated
	// as cloned and must be rejected.
	credential.Counter = 1

	resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignIn", &passkey.BeginSignInRequest{})
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	require.NoError(t, protojson.Unmarshal(body, &beginSignInRes))

	assertionOptions, err = virtualwebauthn.ParseAssertionOptions(beginSignInRes.OptionsJson)
	require.NoError(t, err)
	assertionResponse = virtualwebauthn.CreateAssertionResponse(rp, virtualAuthenticator, credential, *assertionOptions)

	mock.ExpectQuery("-- name: UserGetByID").
		WithArgs(userID.String()).
		WillReturnRows(newPasskeyUserRows(db.User{ID: userID, Username: "alice", Network: db.NetworkTypeInstagram}))
	mock.ExpectQuery("-- name: UserGetPasskeysByID").
		WithArgs(userID.String()).
		WillReturnRows(newPasskeyRows(db.Passkey{
			ID:              credential.ID,
			Name:            testPasskeyName,
			UserID:          userID,
			PublicKey:       capturedPublicKey,
			AttestationType: capturedPasskeyArgs[4].value.(string),
			Aaguid:          capturedPasskeyArgs[5].value.([]byte),
			SignCount:       5,
			Transports:      []string{"internal"},
		}))

	resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignIn", &passkey.FinishSignInRequest{
		SessionId:    beginSignInRes.SessionId,
		ResponseJson: assertionResponse,
	})
	requireConnectError(t, resp, body, connect.CodeInvalidArgument)
	assert.NoError(t, mock.ExpectationsWereMet())
}

func TestPasskeyRegistrationErrors(t *testing.T) {
	rp := virtualwebauthn.RelyingParty{Name: "Raker", ID: testRPID, Origin: testRPOrigin}

	t.Run("UsernameTaken", func(t *testing.T) {
		_, mock, baseURL, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newPasskeyUserRows(db.User{ID: uuid.New(), Username: "alice"}))

		resp, body := callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignUp", &passkey.BeginSignUpRequest{Username: "alice"})
		requireConnectError(t, resp, body, connect.CodeAlreadyExists)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("UnknownSession", func(t *testing.T) {
		_, _, baseURL, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		resp, body := callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignUp", &passkey.FinishSignUpRequest{
			SessionId:    "bogus",
			ResponseJson: "{}",
		})
		requireConnectError(t, resp, body, connect.CodeUnauthenticated)
	})

	t.Run("WrongOrigin", func(t *testing.T) {
		_, mock, baseURL, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		virtualAuthenticator := virtualwebauthn.NewAuthenticator()
		credential := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)

		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newPasskeyUserRows())
		resp, body := callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignUp", &passkey.BeginSignUpRequest{Username: "alice"})
		require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
		var beginSignUpRes passkey.BeginSignUpResponse
		require.NoError(t, protojson.Unmarshal(body, &beginSignUpRes))

		evilRP := virtualwebauthn.RelyingParty{Name: "Raker", ID: testRPID, Origin: "https://evil.example.com"}
		attestationOptions, err := virtualwebauthn.ParseAttestationOptions(beginSignUpRes.OptionsJson)
		require.NoError(t, err)
		attestationResponse := virtualwebauthn.CreateAttestationResponse(evilRP, virtualAuthenticator, credential, *attestationOptions)

		resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignUp", &passkey.FinishSignUpRequest{
			SessionId:    beginSignUpRes.SessionId,
			PasskeyName:  testPasskeyName,
			ResponseJson: attestationResponse,
		})
		requireConnectError(t, resp, body, connect.CodeInvalidArgument)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("TamperedAttestation", func(t *testing.T) {
		_, mock, baseURL, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		virtualAuthenticator := virtualwebauthn.NewAuthenticator()
		credential := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)

		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newPasskeyUserRows())
		resp, body := callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignUp", &passkey.BeginSignUpRequest{Username: "alice"})
		require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
		var beginSignUpRes passkey.BeginSignUpResponse
		require.NoError(t, protojson.Unmarshal(body, &beginSignUpRes))

		attestationOptions, err := virtualwebauthn.ParseAttestationOptions(beginSignUpRes.OptionsJson)
		require.NoError(t, err)
		attestationResponse := virtualwebauthn.CreateAttestationResponse(rp, virtualAuthenticator, credential, *attestationOptions)

		var responseMap map[string]interface{}
		require.NoError(t, json.Unmarshal([]byte(attestationResponse), &responseMap))
		responseFields := responseMap["response"].(map[string]interface{})
		attestationObject := responseFields["attestationObject"].(string)
		responseFields["attestationObject"] = "!" + attestationObject
		tamperedResponse, err := json.Marshal(responseMap)
		require.NoError(t, err)

		resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignUp", &passkey.FinishSignUpRequest{
			SessionId:    beginSignUpRes.SessionId,
			PasskeyName:  testPasskeyName,
			ResponseJson: string(tamperedResponse),
		})
		requireConnectError(t, resp, body, connect.CodeInvalidArgument)
		assert.NoError(t, mock.ExpectationsWereMet())
	})
}

func TestPasskeySignInErrors(t *testing.T) {
	rp := virtualwebauthn.RelyingParty{Name: "Raker", ID: testRPID, Origin: testRPOrigin}

	t.Run("UnknownSession", func(t *testing.T) {
		_, _, baseURL, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		resp, body := callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignIn", &passkey.FinishSignInRequest{
			SessionId:    "bogus",
			ResponseJson: "{}",
		})
		requireConnectError(t, resp, body, connect.CodeUnauthenticated)
	})

	t.Run("UnknownUserHandle", func(t *testing.T) {
		_, mock, baseURL, cleanup := newPasskeyTestServer(t)
		defer cleanup()

		resp, body := callRPC(t, baseURL, "/raker.v1.RakerServer/BeginSignIn", &passkey.BeginSignInRequest{})
		require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
		var beginSignInRes passkey.BeginSignInResponse
		require.NoError(t, protojson.Unmarshal(body, &beginSignInRes))

		unknownUser := uuid.New()
		virtualAuthenticator := virtualwebauthn.NewAuthenticator()
		credential := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)
		virtualAuthenticator.Options.UserHandle = unknownUser[:]

		assertionOptions, err := virtualwebauthn.ParseAssertionOptions(beginSignInRes.OptionsJson)
		require.NoError(t, err)
		assertionResponse := virtualwebauthn.CreateAssertionResponse(rp, virtualAuthenticator, credential, *assertionOptions)

		mock.ExpectQuery("-- name: UserGetByID").
			WithArgs(unknownUser.String()).
			WillReturnRows(newPasskeyUserRows())

		resp, body = callRPC(t, baseURL, "/raker.v1.RakerServer/FinishSignIn", &passkey.FinishSignInRequest{
			SessionId:    beginSignInRes.SessionId,
			ResponseJson: assertionResponse,
		})
		requireConnectError(t, resp, body, connect.CodeInvalidArgument)
		assert.NoError(t, mock.ExpectationsWereMet())
	})
}

func TestGetUserFromHeader(t *testing.T) {
	server, mock, _, cleanup := newPasskeyTestServer(t)
	defer cleanup()

	userID := uuid.New()

	t.Run("BlankCookieHeader", func(t *testing.T) {
		user, err := server.GetUserFromHeader(http.Header{})
		assert.NoError(t, err)
		assert.Nil(t, user)
	})

	t.Run("UnparseableCookieHeader", func(t *testing.T) {
		user, err := server.GetUserFromHeader(http.Header{"Cookie": []string{":::"}})
		assert.NoError(t, err)
		assert.Nil(t, user)
	})

	t.Run("InvalidToken", func(t *testing.T) {
		user, err := server.GetUserFromHeader(http.Header{"Cookie": []string{"jwt=garbage"}})
		assert.NoError(t, err)
		assert.Nil(t, user)
	})

	t.Run("ValidToken", func(t *testing.T) {
		token, _, err := server.Authenticator.Sign("alice")
		require.NoError(t, err)

		mock.ExpectQuery("-- name: UserGetByUsername").
			WithArgs("alice").
			WillReturnRows(newPasskeyUserRows(db.User{ID: userID, Username: "alice", Network: db.NetworkTypeInstagram}))

		user, err := server.GetUserFromHeader(http.Header{"Cookie": []string{"jwt=" + token}})
		if assert.NoError(t, err) && assert.NotNil(t, user) {
			assert.Equal(t, "alice", user.Username)
			assert.Equal(t, userID, user.ID)
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})
}

func TestPasskeyManagement(t *testing.T) {
	userID := uuid.New()
	credentialID := []byte("credential-id")
	aaguid := []byte("aaguid-bytes")

	t.Run("Unauthenticated", func(t *testing.T) {
		server, _, _, cleanup := newPasskeyTestServer(t)
		defer cleanup()

		_, err := server.GetPasskeysList(context.Background(), &emptypb.Empty{})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}

		_, err = server.RenamePasskey(context.Background(), &passkey.Passkey{Id: credentialID, Name: "renamed"})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}

		_, err = server.DeletePasskey(context.Background(), &passkey.Passkey{Id: credentialID})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeUnauthenticated, connect.CodeOf(err))
		}
	})

	t.Run("GetPasskeysList", func(t *testing.T) {
		server, mock, _, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{ID: userID, Username: "alice"})

		mock.ExpectQuery("-- name: UserGetPasskeysByID").
			WithArgs(userID.String()).
			WillReturnRows(newPasskeyRows(
				db.Passkey{ID: credentialID, Name: "laptop", UserID: userID, Aaguid: aaguid},
				db.Passkey{ID: []byte("second-id"), Name: "phone", UserID: userID, Aaguid: aaguid},
			))

		response, err := server.GetPasskeysList(ctx, &emptypb.Empty{})
		require.NoError(t, err)
		require.Len(t, response.Passkeys, 2)
		assert.Equal(t, credentialID, response.Passkeys[0].Id)
		assert.Equal(t, "laptop", response.Passkeys[0].Name)
		assert.Equal(t, aaguid, response.Passkeys[0].Aaguid)
		assert.Equal(t, []byte("second-id"), response.Passkeys[1].Id)
		assert.Equal(t, "phone", response.Passkeys[1].Name)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("RenamePasskey", func(t *testing.T) {
		server, mock, _, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{ID: userID, Username: "alice"})

		mock.ExpectExec("-- name: PasskeyRename").
			WithArgs("renamed", credentialID, userID.String()).
			WillReturnResult(sqlmock.NewResult(0, 1))

		_, err := server.RenamePasskey(ctx, &passkey.Passkey{Id: credentialID, Name: "renamed"})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("DeleteSolePasskeyRejected", func(t *testing.T) {
		server, mock, _, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{ID: userID, Username: "alice"})

		mock.ExpectQuery("-- name: UserGetPasskeysByID").
			WithArgs(userID.String()).
			WillReturnRows(newPasskeyRows(db.Passkey{ID: credentialID, Name: "laptop", UserID: userID, Aaguid: aaguid}))

		_, err := server.DeletePasskey(ctx, &passkey.Passkey{Id: credentialID})
		if assert.Error(t, err) {
			assert.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))
		}
		assert.NoError(t, mock.ExpectationsWereMet())
	})

	t.Run("DeleteSecondPasskey", func(t *testing.T) {
		server, mock, _, cleanup := newPasskeyTestServer(t)
		defer cleanup()
		ctx := context.WithValue(context.Background(), authenticatedUserKey, db.User{ID: userID, Username: "alice"})

		mock.ExpectQuery("-- name: UserGetPasskeysByID").
			WithArgs(userID.String()).
			WillReturnRows(newPasskeyRows(
				db.Passkey{ID: credentialID, Name: "laptop", UserID: userID, Aaguid: aaguid},
				db.Passkey{ID: []byte("second-id"), Name: "phone", UserID: userID, Aaguid: aaguid},
			))
		mock.ExpectExec("-- name: PasskeyDelete").
			WithArgs(credentialID, userID.String()).
			WillReturnResult(sqlmock.NewResult(0, 1))

		_, err := server.DeletePasskey(ctx, &passkey.Passkey{Id: credentialID})
		assert.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet())
	})
}

// configureDevRP attaches a second (dev) relying-party instance to a test
// server, mirroring a configured DevRPID with the dev origin already listed
// in RPOrigins (from which the dev origins are derived).
func configureDevRP(t *testing.T, server *RakerServer) {
	t.Helper()
	devInstance, err := newWebAuthnInstance(testDevRPID, devOriginsFrom(testDevRPID, append(server.Configuration.RPOrigins, testDevRPOrigin)))
	require.NoError(t, err)
	server.WebAuthnDev = devInstance
	server.Configuration.DevRPID = testDevRPID
	server.Configuration.RPOrigins = append(server.Configuration.RPOrigins, testDevRPOrigin)
}

func TestOriginMatches(t *testing.T) {
	cases := []struct {
		name    string
		origin  string
		origins []string
		want    bool
	}{
		{"exact match", testDevRPOrigin, []string{testDevRPOrigin}, true},
		{"case insensitive", "HTTPS://DEV.EXAMPLE.COM", []string{testDevRPOrigin}, true},
		{"second entry matches", testRPOrigin, []string{testDevRPOrigin, testRPOrigin}, true},
		{"port differs", "https://dev.example.com:5173", []string{testDevRPOrigin}, false},
		{"scheme differs", "http://dev.example.com", []string{testDevRPOrigin}, false},
		{"different host", "https://evil.example.com", []string{testDevRPOrigin}, false},
		{"empty origin", "", []string{testDevRPOrigin}, false},
		{"no origins", testDevRPOrigin, nil, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, originMatches(tc.origin, tc.origins))
		})
	}
}

func TestDevOriginsFrom(t *testing.T) {
	origins := []string{
		"http://localhost:5173",
		testDevRPOrigin,
		"https://dev.example.com:5173",
		"https://sub.dev.example.com",
		"not a url",
	}
	assert.Equal(t, []string{testDevRPOrigin, "https://dev.example.com:5173", "https://sub.dev.example.com"}, devOriginsFrom(testDevRPID, origins))
	assert.Empty(t, devOriginsFrom("", origins))
	assert.Empty(t, devOriginsFrom(testDevRPID, nil))
}

// TestWebAuthnSelectionDerivesDevOriginsFromRPOrigins covers setups where the
// dev origin is already listed in the primary RPOrigins: selection must pick
// the dev instance for that origin using only DevRPID + RPOrigins.
func TestWebAuthnSelectionDerivesDevOriginsFromRPOrigins(t *testing.T) {
	server, _, _, cleanup := newPasskeyTestServer(t)
	defer cleanup()
	configureDevRP(t, server)

	assert.Equal(t, []string{testDevRPOrigin}, devOriginsFrom(server.Configuration.DevRPID, server.Configuration.RPOrigins))

	ctx := context.WithValue(context.Background(), requestOriginKey, testDevRPOrigin)
	assert.Same(t, server.WebAuthnDev, server.webAuthnForContext(ctx))

	ctx = context.WithValue(context.Background(), requestOriginKey, testRPOrigin)
	assert.Same(t, server.WebAuthn, server.webAuthnForContext(ctx))
}

func TestWebAuthnForContextSelectsDevInstanceByOrigin(t *testing.T) {
	server, _, _, cleanup := newPasskeyTestServer(t)
	defer cleanup()
	configureDevRP(t, server)

	cases := []struct {
		name    string
		origin  string
		wantDev bool
	}{
		{"dev origin", testDevRPOrigin, true},
		{"primary origin", testRPOrigin, false},
		{"no origin", "", false},
		{"unknown origin", "https://evil.example.com", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			if tc.origin != "" {
				ctx = context.WithValue(ctx, requestOriginKey, tc.origin)
			}
			got := server.webAuthnForContext(ctx)
			if tc.wantDev {
				assert.Same(t, server.WebAuthnDev, got)
			} else {
				assert.Same(t, server.WebAuthn, got)
			}
		})
	}
}

func TestWebAuthnForContextWithoutDevInstanceUsesPrimary(t *testing.T) {
	server, _, _, cleanup := newPasskeyTestServer(t)
	defer cleanup()

	ctx := context.WithValue(context.Background(), requestOriginKey, testDevRPOrigin)
	assert.Same(t, server.WebAuthn, server.webAuthnForContext(ctx))
	assert.Same(t, server.WebAuthn, server.webAuthnForSession(authenticator.WebAuthnSession{RPID: testDevRPID}))
}

func TestWebAuthnForSessionSelectsInstanceByRPID(t *testing.T) {
	server, _, _, cleanup := newPasskeyTestServer(t)
	defer cleanup()
	configureDevRP(t, server)

	assert.Same(t, server.WebAuthnDev, server.webAuthnForSession(authenticator.WebAuthnSession{RPID: testDevRPID}))
	assert.Same(t, server.WebAuthn, server.webAuthnForSession(authenticator.WebAuthnSession{RPID: testRPID}))
	assert.Same(t, server.WebAuthn, server.webAuthnForSession(authenticator.WebAuthnSession{}))
}

func TestAuthGateStashesOrigin(t *testing.T) {
	server, _, _, cleanup := newPasskeyTestServer(t)
	defer cleanup()
	configureDevRP(t, server)

	gate := server.NewAuthGate()
	spec := connect.Spec{Procedure: "/raker.v1.RakerServer/BeginSignIn"}

	header := http.Header{}
	header.Set("Origin", testDevRPOrigin)
	ctx, err := gate(context.Background(), spec, connect.Peer{}, header)
	require.NoError(t, err)
	assert.Equal(t, testDevRPOrigin, ctx.Value(requestOriginKey))
	assert.Same(t, server.WebAuthnDev, server.webAuthnForContext(ctx))

	ctx, err = gate(context.Background(), spec, connect.Peer{}, http.Header{})
	require.NoError(t, err)
	assert.Same(t, server.WebAuthn, server.webAuthnForContext(ctx))
}

func TestBeginSignInSelectsRPIDByOrigin(t *testing.T) {
	server, _, baseURL, cleanup := newPasskeyTestServer(t)
	defer cleanup()
	configureDevRP(t, server)

	cases := []struct {
		name     string
		origin   string
		wantRPID string
	}{
		{"dev origin", testDevRPOrigin, testDevRPID},
		{"primary origin", testRPOrigin, testRPID},
		{"no origin", "", testRPID},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, body := callRPCWithOrigin(t, baseURL, "/raker.v1.RakerServer/BeginSignIn", &passkey.BeginSignInRequest{}, tc.origin)
			require.Equal(t, http.StatusOK, resp.StatusCode, string(body))

			var beginSignInRes passkey.BeginSignInResponse
			require.NoError(t, protojson.Unmarshal(body, &beginSignInRes))

			assertionOptions, err := virtualwebauthn.ParseAssertionOptions(beginSignInRes.OptionsJson)
			require.NoError(t, err)
			assert.Equal(t, tc.wantRPID, assertionOptions.RelyingPartyID)

			session, tracked := server.WebAuthnSessionStore.Get(beginSignInRes.SessionId)
			require.True(t, tracked, "expected the sign-in session to be tracked")
			assert.Equal(t, tc.wantRPID, session.RPID)
		})
	}
}

// TestPasskeyRegistrationUnderDevRP runs a full registration ceremony against
// the dev instance. FinishSignUp must select that instance via the session's
// recorded RPID — the primary instance would reject the attestation because
// its RP ID hash differs.
func TestPasskeyRegistrationUnderDevRP(t *testing.T) {
	server, mock, baseURL, cleanup := newPasskeyTestServer(t)
	defer cleanup()
	configureDevRP(t, server)

	rp := virtualwebauthn.RelyingParty{Name: "Raker", ID: testDevRPID, Origin: testDevRPOrigin}
	virtualAuthenticator := virtualwebauthn.NewAuthenticator()
	credential := virtualwebauthn.NewCredential(virtualwebauthn.KeyTypeEC2)

	mock.ExpectQuery("-- name: UserGetByUsername").
		WithArgs("alice").
		WillReturnRows(newPasskeyUserRows())

	resp, body := callRPCWithOrigin(t, baseURL, "/raker.v1.RakerServer/BeginSignUp", &passkey.BeginSignUpRequest{Username: "alice"}, testDevRPOrigin)
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	var beginSignUpRes passkey.BeginSignUpResponse
	require.NoError(t, protojson.Unmarshal(body, &beginSignUpRes))

	attestationOptions, err := virtualwebauthn.ParseAttestationOptions(beginSignUpRes.OptionsJson)
	require.NoError(t, err)
	assert.Equal(t, testDevRPID, attestationOptions.RelyingPartyID)

	userID, err := uuid.FromBytes([]byte(attestationOptions.UserID))
	require.NoError(t, err)

	session, tracked := server.WebAuthnSessionStore.Get(beginSignUpRes.SessionId)
	require.True(t, tracked, "expected the registration session to be tracked")
	assert.Equal(t, testDevRPID, session.RPID)

	attestationResponse := virtualwebauthn.CreateAttestationResponse(rp, virtualAuthenticator, credential, *attestationOptions)

	mock.ExpectBegin()
	mock.ExpectQuery("-- name: UserAdd").
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnRows(newPasskeyUserRows(db.User{ID: userID, Username: "alice", Network: db.NetworkTypeInstagram}))
	mock.ExpectExec("-- name: UserCreatePasskey").
		WithArgs(sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg(), sqlmock.AnyArg()).
		WillReturnResult(sqlmock.NewResult(1, 1))
	mock.ExpectCommit()

	resp, body = callRPCWithOrigin(t, baseURL, "/raker.v1.RakerServer/FinishSignUp", &passkey.FinishSignUpRequest{
		SessionId:    beginSignUpRes.SessionId,
		PasskeyName:  testPasskeyName,
		ResponseJson: attestationResponse,
	}, testDevRPOrigin)
	require.Equal(t, http.StatusOK, resp.StatusCode, string(body))
	assert.NoError(t, mock.ExpectationsWereMet())
}
