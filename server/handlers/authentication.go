package handlers

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"

	"connectrpc.com/connect"
	"github.com/AppleGamer22/raker/server/authenticator"
	v1 "github.com/AppleGamer22/raker/server/buf/proto/raker/v1"
	"github.com/AppleGamer22/raker/server/buf/proto/raker/v1/passkey"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/charmbracelet/log"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/google/uuid"
	"google.golang.org/protobuf/types/known/emptypb"
)

var unauthenticatedProcedures = map[string]struct{}{
	"/raker.v1.RakerServer/SignInInstagram": {},
	"/raker.v1.RakerServer/SignUpInstagram": {},
	"/raker.v1.RakerServer/BeginSignIn":     {},
	"/raker.v1.RakerServer/FinishSignIn":    {},
}

var optionalAuthenticatedProcedures = map[string]struct{}{
	"/raker.v1.RakerServer/BeginSignUp":  {},
	"/raker.v1.RakerServer/FinishSignUp": {},
}

func (server *RakerServer) ApproveSession(ctx context.Context, user db.User) error {
	webToken, expiry, err := server.Authenticator.Sign(user.Username)
	if err != nil {
		log.Error(err, "ID", user.Username)
		return connect.NewError(connect.CodeUnauthenticated, errors.New("incorrect credentials"))
	}

	cookie := &http.Cookie{
		Name:     "jwt",
		Value:    webToken,
		Path:     "/",
		Expires:  expiry,
		Secure:   server.Configuration.SecureCookie,
		HttpOnly: false,
	}

	// Based on https://connectrpc.com/docs/go/headers-and-trailers/#headers
	callInfo, ok := connect.CallInfoForHandlerContext(ctx)
	if !ok {
		return errors.New("can't access headers: no CallInfo for handler context")
	}

	callInfo.ResponseHeader().Set("Set-Cookie", cookie.String())
	return nil
}

// SignUpInstagram implements [v1connect.RakerServerHandler].
func (server *RakerServer) SignUpInstagram(ctx context.Context, request *v1.SignUpRequest) (*emptypb.Empty, error) {
	username := request.Username
	password := request.Password
	sessionID := ""
	userID := ""
	if request.SessionId != nil && request.UserId != nil {
		sessionID = *request.SessionId
		userID = *request.UserId
	}
	_, err := server.DBClient.UserGetByUsername(context.Background(), username)
	if err == nil {
		log.Error("username already exists", "username", username)
		return &emptypb.Empty{}, connect.NewError(connect.CodeAlreadyExists, errors.New("username already exists"))
	}

	hashed, err := authenticator.Hash(password)
	if err != nil {
		return &emptypb.Empty{}, connect.NewError(connect.CodeCanceled, errors.New("failed to store credentials securely"))
	}

	_, err = server.DBClient.UserAdd(context.Background(), db.UserAddParams{
		Username:           username,
		PasswordHash:       hashed,
		InstagramSessionID: sessionID,
		InstagramUserID:    userID,
	})
	if err != nil {
		log.Error(err)
		return &emptypb.Empty{}, connect.NewError(connect.CodeInternal, err)
	}

	_, err = server.SignInInstagram(ctx, &v1.SignInRequest{
		Username: request.Username,
		Password: request.Password,
	})

	return &emptypb.Empty{}, err
}

// SignInInstagram implements [v1connect.RakerServerHandler].
func (server *RakerServer) SignInInstagram(ctx context.Context, request *v1.SignInRequest) (*emptypb.Empty, error) {
	username := request.Username
	password := request.Password
	user, err := server.DBClient.UserGetByUsername(context.Background(), username)
	if err != nil {
		log.Error(err)
		return &emptypb.Empty{}, connect.NewError(connect.CodeUnauthenticated, errors.New("incorrect credentials"))
	}

	if err := authenticator.Compare(user.PasswordHash, password); err != nil {
		log.Error(err)
		return &emptypb.Empty{}, connect.NewError(connect.CodeUnauthenticated, errors.New("incorrect credentials"))

	}

	if err := server.ApproveSession(ctx, user); err != nil {
		log.Error(err)
		return nil, err
	}

	return &emptypb.Empty{}, nil
}

func (server *RakerServer) GetUserFromCookie(cookie *http.Cookie) (db.User, error) {
	username, err := server.Authenticator.Parse(cookie.Value)
	if err != nil {
		return db.User{}, err
	}

	user, err := server.DBClient.UserGetByUsername(context.Background(), username)
	return user, err
}

func (server *RakerServer) GetUserFromHeader(header http.Header) (*db.User, error) {
	rawCookies := header.Get("Cookie")
	if rawCookies == "" {
		return nil, nil
	}

	cookies, err := http.ParseCookie(rawCookies)
	if err != nil {
		log.Error(err)
		return nil, nil
	}

	for _, cookie := range cookies {
		if cookie.Name != "jwt" {
			continue
		}

		username, err := server.Authenticator.Parse(cookie.Value)
		if err != nil {
			log.Error(err)
			// Treat an invalid or expired token as anonymous, so that
			// optionally-authenticated procedures can still proceed.
			return nil, nil
		}

		user, err := server.DBClient.UserGetByUsername(context.Background(), username)
		if err != nil {
			log.Error(err)
			return nil, err
		}

		return &user, nil
	}

	return nil, nil
}

// originMatches reports whether origin matches any of the configured RP
// origins, comparing scheme and host case-insensitively (as go-webauthn does
// for fully-qualified origins) and falling back to exact string equality.
func originMatches(origin string, origins []string) bool {
	if origin == "" {
		return false
	}
	parsedOrigin, originErr := url.Parse(origin)
	for _, candidate := range origins {
		if origin == candidate {
			return true
		}
		parsedCandidate, candidateErr := url.Parse(candidate)
		if originErr != nil || candidateErr != nil {
			continue
		}
		if parsedOrigin.Host == "" || parsedCandidate.Host == "" {
			continue
		}
		if strings.EqualFold(parsedOrigin.Scheme, parsedCandidate.Scheme) && strings.EqualFold(parsedOrigin.Host, parsedCandidate.Host) {
			return true
		}
	}
	return false
}

// devOriginsFrom filters origins down to those on the given RP ID host (or a
// subdomain of it), so the dev instance reuses the primary RPOrigins list.
func devOriginsFrom(rpid string, origins []string) []string {
	var derived []string
	for _, candidate := range origins {
		parsed, err := url.Parse(candidate)
		if err != nil || parsed.Host == "" {
			continue
		}
		host := parsed.Hostname()
		if strings.EqualFold(host, rpid) || strings.HasSuffix(strings.ToLower(host), "."+strings.ToLower(rpid)) {
			derived = append(derived, candidate)
		}
	}
	return derived
}

// webAuthnForOrigin selects the dev instance when origin is one of the
// RPOrigins entries on the DevRPID host, otherwise the primary instance.
func (server *RakerServer) webAuthnForOrigin(origin string) *webauthn.WebAuthn {
	devOrigins := devOriginsFrom(server.Configuration.DevRPID, server.Configuration.RPOrigins)
	if server.WebAuthnDev != nil && originMatches(origin, devOrigins) {
		return server.WebAuthnDev
	}
	return server.WebAuthn
}

func (server *RakerServer) webAuthnForContext(ctx context.Context) *webauthn.WebAuthn {
	origin, _ := ctx.Value(requestOriginKey).(string)
	return server.webAuthnForOrigin(origin)
}

// webAuthnForSession selects the instance that began the session, recorded
// via WebAuthnSession.RPID. Sessions without one use the primary instance.
func (server *RakerServer) webAuthnForSession(session authenticator.WebAuthnSession) *webauthn.WebAuthn {
	if server.WebAuthnDev != nil && session.RPID != "" && session.RPID == server.Configuration.DevRPID {
		return server.WebAuthnDev
	}
	return server.WebAuthn
}

func (server *RakerServer) rpidOf(instance *webauthn.WebAuthn) string {
	if server.WebAuthnDev != nil && instance == server.WebAuthnDev {
		return server.Configuration.DevRPID
	}
	return server.Configuration.RPID
}

func (server *RakerServer) NewAuthGate() connect.RequestGateFunc {
	return func(ctx context.Context, spec connect.Spec, peer connect.Peer, header http.Header) (context.Context, error) {
		if origin := header.Get("Origin"); origin != "" {
			ctx = context.WithValue(ctx, requestOriginKey, origin)
		}
		if _, ok := unauthenticatedProcedures[spec.Procedure]; ok {
			// sign-in/up
			return ctx, nil
		}

		user, err := server.GetUserFromHeader(header)
		if err != nil {
			return nil, err
		}

		if user != nil {
			return context.WithValue(ctx, authenticatedUserKey, *user), nil
		}

		if _, ok := optionalAuthenticatedProcedures[spec.Procedure]; ok {
			return ctx, nil
		}

		return nil, connect.NewError(
			connect.CodeUnauthenticated,
			errors.New("no token provided"),
		)
	}
}

// EditUserCredentials implements [v1connect.RakerServerHandler].
func (server *RakerServer) EditUserCredentials(ctx context.Context, request *v1.EditUserCredentialsRequest) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	passwordHash := user.PasswordHash
	shouldUpdate := request.Password != nil && len(*request.Password) > 0
	if shouldUpdate {
		hashed, err := authenticator.Hash(*request.Password)
		if err != nil {
			log.Error(err)
			return &emptypb.Empty{}, connect.NewError(connect.CodeInternal, errors.New("failed to store credentials securely"))
		}
		passwordHash = hashed
	}

	instagramSessionID := user.InstagramSessionID
	instagramUserID := user.InstagramUserID
	threadsSessionID := user.ThreadsSessionID
	threadsUserID := user.ThreadsUserID
	tiktokSessionID := user.TiktokSessionID
	tiktokSessionIDGuard := user.TiktokSessionIDGuard

	updates := []struct {
		target   *string
		incoming *string
	}{
		{&instagramSessionID, request.InstagramSessionId},
		{&instagramUserID, request.InstagramUserId},
		{&threadsSessionID, request.ThreadsSessionId},
		{&threadsUserID, request.ThreadsUserId},
		{&tiktokSessionID, request.TiktokSessionId},
		{&tiktokSessionIDGuard, request.TiktokSessionIdGuard},
	}
	for _, u := range updates {
		if u.incoming != nil && len(*u.incoming) > 0 {
			*u.target = *u.incoming
			shouldUpdate = true
		}
	}

	if shouldUpdate {
		err := server.DBClient.UserUpdateCredentials(ctx, db.UserUpdateCredentialsParams{
			Username:             user.Username,
			PasswordHash:         passwordHash,
			InstagramSessionID:   instagramSessionID,
			InstagramUserID:      instagramUserID,
			TiktokSessionID:      tiktokSessionID,
			TiktokSessionIDGuard: tiktokSessionIDGuard,
			ThreadsSessionID:     threadsSessionID,
			ThreadsUserID:        threadsUserID,
		})
		if err != nil {
			log.Error(err)
			return &emptypb.Empty{}, connect.NewError(connect.CodeInternal, err)
		}
	}

	return &emptypb.Empty{}, nil
}

// BeginSignUp implements [v1connect.RakerServerHandler].
func (server *RakerServer) BeginSignUp(ctx context.Context, request *passkey.BeginSignUpRequest) (*passkey.BeginSignUpResponse, error) {
	user, isAuthenticated := ctx.Value(authenticatedUserKey).(db.User)
	if !isAuthenticated && request.Username == "" {
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("username required"))
	}

	if !isAuthenticated {
		_, err := server.DBClient.UserGetByUsername(context.Background(), request.Username)
		if err == nil {
			log.Error("username already exists", "username", request.Username)
			return nil, connect.NewError(connect.CodeAlreadyExists, errors.New("username already exists"))
		}
		user = db.User{ID: uuid.New(), Username: request.Username}
	}

	userEntity := &authenticator.UserEntity{ID: user.ID, Username: user.Username}
	webAuthn := server.webAuthnForContext(ctx)
	options, sessionData, err := webAuthn.BeginRegistration(userEntity)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	sessionID := uuid.NewString()
	server.WebAuthnSessionStore.Set(sessionID, authenticator.WebAuthnSession{
		WebAuthnSession: *sessionData,
		UserID:          userEntity.ID,
		Username:        userEntity.Username,
		RPID:            server.rpidOf(webAuthn),
	})

	optionsJSON, _ := json.Marshal(options)

	return &passkey.BeginSignUpResponse{
		SessionId:   sessionID,
		OptionsJson: string(optionsJSON),
	}, nil
}

// FinishSignUp implements [v1connect.RakerServerHandler].
func (server *RakerServer) FinishSignUp(ctx context.Context, request *passkey.FinishSignUpRequest) (*emptypb.Empty, error) {
	sessionData, ok := server.WebAuthnSessionStore.Get(request.GetSessionId())
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("session expired or invalid"))
	}

	signedInUser, isAuthenticated := ctx.Value(authenticatedUserKey).(db.User)
	if isAuthenticated && signedInUser.ID != sessionData.UserID {
		return nil, connect.NewError(connect.CodePermissionDenied, errors.New("passkey registration session does not belong to the signed-in user"))
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "", bytes.NewReader([]byte(request.GetResponseJson())))
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	httpReq.Header.Set("Content-Type", "application/json")

	userEntity := &authenticator.UserEntity{ID: sessionData.UserID, Username: sessionData.Username}
	credential, err := server.webAuthnForSession(sessionData).FinishRegistration(userEntity, sessionData.WebAuthnSession, httpReq)
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("passkey verification failed: %w", err))
	}

	var transports []string
	for _, t := range credential.Transport {
		transports = append(transports, string(t))
	}

	var tx *sql.Tx
	var qtx *db.Queries
	targetUser := db.User{ID: sessionData.UserID, Username: sessionData.Username}
	if isAuthenticated {
		qtx = server.DBClient
		targetUser = signedInUser
	} else {
		tx, err = server.DBConnection.Begin()
		if err != nil {
			log.Error(err)
			return nil, connect.NewError(connect.CodeInternal, err)
		}
		defer tx.Rollback()
		qtx = server.DBClient.WithTx(tx)

		targetUser, err = qtx.UserAdd(ctx, db.UserAddParams{Username: userEntity.Username, ID: sessionData.UserID})
		if err != nil {
			log.Error(err)
			return nil, connect.NewError(connect.CodeInternal, err)
		}
	}

	err = qtx.UserCreatePasskey(ctx, db.UserCreatePasskeyParams{
		PasskeyID:       credential.ID,
		UserID:          targetUser.ID,
		PublicKey:       credential.PublicKey,
		AttestationType: credential.AttestationType,
		Aaguid:          credential.Authenticator.AAGUID,
		SignCount:       int64(credential.Authenticator.SignCount),
		Transports:      transports,
		Name:            request.PasskeyName,
		BackupEligible:  credential.Flags.BackupEligible,
		BackupState:     credential.Flags.BackupState,
	})
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	if tx != nil {
		if err := tx.Commit(); err != nil {
			log.Error(err)
			return nil, connect.NewError(connect.CodeInternal, err)
		}
	}

	// if err := server.ApproveSession(ctx, user); err != nil {
	// 	log.Error(err)
	// 	return &webauthnproto.FinishResponse{}, err
	// }

	server.WebAuthnSessionStore.Delete(request.GetSessionId())

	return nil, nil
}

// BeginSignIn implements [v1connect.RakerServerHandler].
func (server *RakerServer) BeginSignIn(ctx context.Context, request *passkey.BeginSignInRequest) (*passkey.BeginSignInResponse, error) {
	// Discoverable/Passkey flow (allowCredentials will be empty)
	webAuthn := server.webAuthnForContext(ctx)
	options, sessionData, err := webAuthn.BeginDiscoverableLogin()
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	sessionID := uuid.NewString()
	server.WebAuthnSessionStore.Set(sessionID, authenticator.WebAuthnSession{WebAuthnSession: *sessionData, RPID: server.rpidOf(webAuthn)})

	optionsJSON, _ := json.Marshal(options.Response)

	return &passkey.BeginSignInResponse{
		SessionId:   sessionID,
		OptionsJson: string(optionsJSON),
	}, nil
}

// FinishSignIn implements [v1connect.RakerServerHandler].
func (server *RakerServer) FinishSignIn(ctx context.Context, request *passkey.FinishSignInRequest) (*emptypb.Empty, error) {
	sessionData, ok := server.WebAuthnSessionStore.Get(request.GetSessionId())
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("session expired or invalid"))
	}

	httpReq, err := http.NewRequestWithContext(ctx, http.MethodPost, "", bytes.NewReader([]byte(request.GetResponseJson())))
	if err != nil {
		return nil, connect.NewError(connect.CodeInvalidArgument, err)
	}
	httpReq.Header.Set("Content-Type", "application/json")

	var loggedInUser *db.User

	credential, err := server.webAuthnForSession(sessionData).FinishDiscoverableLogin(
		func(rawID []byte, userHandle []byte) (webauthn.User, error) {
			// Extract UUID from passkey's userHandle
			userID, err := uuid.FromBytes(userHandle)
			if err != nil {
				log.Error(err)
				return nil, fmt.Errorf("invalid userHandle: %w", err)
			}
			// log.Printf("Lookup User ID: %s", userID)

			// Look up user in database
			user, err := server.DBClient.UserGetByID(ctx, userID)
			if err != nil {
				log.Error(err)
				return nil, fmt.Errorf("user not found: %w", err)
			}
			loggedInUser = &user

			// Fetch passkeys belonging to this user
			dbKeys, err := server.DBClient.UserGetPasskeysByID(ctx, user.ID)
			if err != nil {
				log.Error(err)
				return nil, err
			}
			// log.Printf("Found %d keys in DB for user", len(dbKeys))

			var credentials []webauthn.Credential
			for _, k := range dbKeys {
				credentials = append(credentials, webauthn.Credential{
					ID:              k.ID,
					PublicKey:       k.PublicKey,
					AttestationType: k.AttestationType,
					Authenticator:   webauthn.Authenticator{SignCount: uint32(k.SignCount)},
					Flags: webauthn.CredentialFlags{
						BackupEligible: k.BackupEligible,
						BackupState:    k.BackupState,
					},
				})
			}

			// Return user entity containing their public keys for signature verification
			return &authenticator.UserEntity{
				ID:       user.ID,
				Username: user.Username,
				Passkeys: credentials,
			}, nil
		},
		sessionData.WebAuthnSession,
		httpReq,
	)
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInvalidArgument, fmt.Errorf("login failed: %w", err))
	}

	// go-webauthn only flags a signature counter regression as a warning
	// instead of failing the ceremony, so reject replayed/cloned
	// credentials here before updating the stored sign count.
	if credential.Authenticator.CloneWarning {
		log.Error("passkey signature counter regression", "user", loggedInUser.Username)
		return nil, connect.NewError(connect.CodeInvalidArgument, errors.New("this passkey appears to be cloned"))
	}

	if err := server.DBClient.PasskeyUpdateSignCount(ctx, credential.ID); err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	if err := server.ApproveSession(ctx, *loggedInUser); err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	server.WebAuthnSessionStore.Delete(request.GetSessionId())

	return nil, nil
}

// RenamePasskey implements [v1connect.RakerServerHandler].
func (server *RakerServer) RenamePasskey(ctx context.Context, request *passkey.Passkey) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	err := server.DBClient.PasskeyRename(ctx, db.PasskeyRenameParams{
		Name:      request.Name,
		PasskeyID: request.Id,
		UserID:    user.ID,
	})
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return nil, nil
}

// DeletePasskey implements [v1connect.RakerServerHandler].
func (server *RakerServer) DeletePasskey(ctx context.Context, request *passkey.Passkey) (*emptypb.Empty, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	passkeys, err := server.DBClient.UserGetPasskeysByID(ctx, user.ID)
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	if len(passkeys) < 2 {
		return nil, connect.NewError(connect.CodeFailedPrecondition, errors.New("you have only one passkey, you'll need to add another one before deleting this passkey."))
	}

	err = server.DBClient.PasskeyDelete(ctx, db.PasskeyDeleteParams{
		PasskeyID: request.Id,
		UserID:    user.ID,
	})
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	return nil, nil
}

// GetPasskeysList implements [v1connect.RakerServerHandler].
func (server *RakerServer) GetPasskeysList(ctx context.Context, request *emptypb.Empty) (*passkey.PasskeysSettingsDisplay, error) {
	user, ok := ctx.Value(authenticatedUserKey).(db.User)
	if !ok {
		return nil, connect.NewError(connect.CodeUnauthenticated, errors.New("not authenticated"))
	}

	passkeys, err := server.DBClient.UserGetPasskeysByID(ctx, user.ID)
	if err != nil {
		log.Error(err)
		return nil, connect.NewError(connect.CodeInternal, err)
	}

	passkeySettingsList := make([]*passkey.Passkey, 0, len(passkeys))
	for _, p := range passkeys {
		passkeySettingsList = append(passkeySettingsList, &passkey.Passkey{
			Id:     p.ID,
			Name:   p.Name,
			Aaguid: p.Aaguid,
		})
	}

	return &passkey.PasskeysSettingsDisplay{Passkeys: passkeySettingsList}, nil
}
