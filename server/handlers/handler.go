package handlers

import (
	"database/sql"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"connectrpc.com/connect"
	"connectrpc.com/validate"
	"github.com/AppleGamer22/raker/server/authenticator"
	"github.com/AppleGamer22/raker/server/buf/connect/raker/v1/v1connect"
	"github.com/AppleGamer22/raker/server/db"
	"github.com/go-webauthn/webauthn/protocol"
	"github.com/go-webauthn/webauthn/webauthn"
	"github.com/spf13/viper"

	"github.com/charmbracelet/log"
)

type contextKey int

const authenticatedUserKey contextKey = 0

const requestOriginKey contextKey = 1

type Configuration struct {
	Secret       string
	URI          string
	Database     string
	Storage      string
	Directories  bool
	SecureCookie bool
	Port         uint
	RPID         string
	RPOrigins    []string
	// DevRPID optionally configures a second WebAuthn relying party (e.g. a
	// Tailscale hostname) usable alongside the primary one. Intended for
	// development only; empty means a single instance. The dev instance's
	// origins are derived from RPOrigins entries on the DevRPID host.
	DevRPID string
}

type RakerServer struct {
	Configuration
	DBConnection   *sql.DB
	DBClient       *db.Queries
	storageHandler *storageHandler
	Authenticator  authenticator.Authenticator
	WebAuthn       *webauthn.WebAuthn
	// WebAuthnDev is the optional second relying party selected by request
	// Origin; nil unless DevRPID is configured.
	WebAuthnDev          *webauthn.WebAuthn
	WebAuthnSessionStore *authenticator.WebAuthnSessionStore
	HTTPServer           http.Server
}

func (server *RakerServer) storage() *storageHandler {
	if server.storageHandler != nil {
		return server.storageHandler
	}
	return &StorageHandler
}

// type rakerServerHandlerAdapter struct {
// 	*RakerServer
// }

// func (a *rakerServerHandlerAdapter) SignInInstagram(ctx context.Context, req *v1.SignInRequest) (*emptypb.Empty, error) {
// 	resp, err := a.RakerServer.SignInInstagram(ctx, req)
// 	if err != nil {
// 		return nil, err
// 	}
// 	if resp == nil || resp.Msg == nil {
// 		return &emptypb.Empty{}, nil
// 	}
// 	return resp.Msg, nil
// }

// newWebAuthnInstance builds one relying-party instance. go-webauthn allows
// only a single RPID per instance, so serving a second RP ID (dev) requires
// a second instance selected per request.
func newWebAuthnInstance(rpid string, origins []string) (*webauthn.WebAuthn, error) {
	return webauthn.New(&webauthn.Config{
		RPDisplayName:         "Raker",
		RPID:                  rpid,
		RPOrigins:             origins,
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
}

func NewRakerServer() (*RakerServer, error) {
	rakerServer := RakerServer{
		WebAuthnSessionStore: authenticator.NewSessionStore(),
		Configuration: Configuration{
			Database:    "raker",
			Storage:     ".",
			Directories: false,
			Port:        4100,
		},
	}

	if err1 := viper.ReadInConfig(); err1 != nil {
		if _, err := os.Stat("/.dockerenv"); err != nil {
			log.Error(err1)
		}
	}

	if err := viper.Unmarshal(&rakerServer.Configuration); err != nil {
		log.Fatal(err)
	}

	wa, err := newWebAuthnInstance(rakerServer.Configuration.RPID, rakerServer.Configuration.RPOrigins)
	if err != nil {
		log.Fatal(err)
	}

	rakerServer.WebAuthn = wa

	if rakerServer.Configuration.DevRPID != "" {
		devOrigins := devOriginsFrom(rakerServer.Configuration.DevRPID, rakerServer.Configuration.RPOrigins)
		devWA, err := newWebAuthnInstance(rakerServer.Configuration.DevRPID, devOrigins)
		if err != nil {
			log.Fatal(err)
		}
		rakerServer.WebAuthnDev = devWA
	}

	if rakerServer.Configuration.Secret == "" && !viper.IsSet("secret") {
		log.Fatal("A JWT secret must be set via a config file or an environment variable")
	}

	rakerServer.Authenticator = authenticator.New(rakerServer.Configuration.Secret)

	connection, err := sql.Open("postgres", rakerServer.URI)

	if err != nil {
		log.Fatal(err)
	}

	if err := connection.Ping(); err != nil {
		log.Fatal(err)
	}
	rakerServer.DBConnection = connection
	pgdb := db.New(connection)
	rakerServer.DBClient = pgdb

	rpcPath, handler := v1connect.NewRakerServerHandler(
		&rakerServer,
		connect.WithRequestGate(rakerServer.NewAuthGate()),
		connect.WithInterceptors(validate.NewInterceptor()),
	)

	mux := http.NewServeMux()
	// Connect RPC
	mux.Handle(fmt.Sprintf("/api%s", rpcPath), http.StripPrefix("/api", handler))
	// Storage
	mux.Handle("/api/storage/", http.StripPrefix("/api/storage", rakerServer.NewStorageHandler(rakerServer.Configuration.Storage, rakerServer.Configuration.Directories)))
	// React client: serve static files from vdist, but fall back to index.html
	fileServer := http.FileServer(http.Dir("vdist"))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		// Try to serve the requested file; if it doesn't exist, serve index.html
		reqPath := strings.TrimPrefix(r.URL.Path, "/")
		fullPath := filepath.Join("vdist", reqPath)
		if info, err := os.Stat(fullPath); err == nil && !info.IsDir() {
			fileServer.ServeHTTP(w, r)
			return
		}
		http.ServeFile(w, r, filepath.Join("vdist", "index.html"))
	})

	protocols := new(http.Protocols)
	protocols.SetHTTP1(true)
	protocols.SetUnencryptedHTTP2(true)

	rakerServer.HTTPServer = http.Server{
		Addr:      fmt.Sprintf(":%d", rakerServer.Configuration.Port),
		Handler:   NewLoggerMiddleware(mux),
		Protocols: protocols,
		ErrorLog: log.Default().StandardLog(log.StandardLogOptions{
			ForceLevel: log.ErrorLevel,
		}),
	}

	return &rakerServer, nil
}

func init() {
	// viper.SetEnvPrefix("raker")
	viper.AutomaticEnv()
	viper.BindEnv("SECRET")
	viper.BindEnv("URI")
	viper.BindEnv("DATABASE")
	viper.BindEnv("STORAGE")
	viper.BindEnv("DIRECTORIES")
	viper.BindEnv("SECURE_COOKIES")
	viper.BindEnv("PORT")
	viper.BindEnv("RPID")
	viper.BindEnv("RPORIGINS")
	viper.BindEnv("DEVRPID")
	viper.SetConfigName(".raker")
	viper.SetConfigType("yaml")
	viper.AddConfigPath(".")
}
