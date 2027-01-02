// CheckNetwork hosted edition: a separate single-tenant HTTPS process.
package main

import (
	"context"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"golang.org/x/net/netutil"
	"golang.org/x/term"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
func run(args []string) error {
	usage := errors.New("usage: checknetwork-service init -data ABS_DIR -admin NAME | serve -data ABS_DIR -origin https://HOST:PORT -cert FILE -key FILE [-listen 127.0.0.1:8443] [-allow-remote] [-local-listen 127.0.0.1:8080] [-bearer-sha256-file FILE] [-targets FILE]")
	if len(args) == 0 {
		return usage
	}
	f := flag.NewFlagSet(args[0], flag.ContinueOnError)
	f.SetOutput(io.Discard)
	dir := f.String("data", "", "private state directory")
	if args[0] == "init" {
		name := f.String("admin", "", "initial administrator")
		if f.Parse(args[1:]) != nil || f.NArg() != 0 || !validName.MatchString(*name) || !private(*dir, true) {
			return usage
		}
		fd := int(os.Stdin.Fd())
		if !term.IsTerminal(fd) {
			return errors.New("interactive terminal required")
		}
		fmt.Fprint(os.Stderr, "Passphrase (15+ characters): ")
		first, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		if err != nil {
			return errors.New("input cancelled")
		}
		defer clear(first)
		fmt.Fprint(os.Stderr, "Confirm: ")
		second, err := term.ReadPassword(fd)
		fmt.Fprintln(os.Stderr)
		defer clear(second)
		if err != nil || string(first) != string(second) {
			return errors.New("confirmation failed")
		}
		return initialize(*dir, *name, string(first))
	}
	addr := f.String("listen", "127.0.0.1:8443", "TLS listener")
	remote := f.Bool("allow-remote", false, "allow authenticated TLS on a specific non-loopback address")
	local := f.String("local-listen", "", "optional direct loopback-only HTTP console without login")
	digest := f.String("bearer-sha256-file", "", "optional SHA-256 verifier for the HTTPS API only")
	origin := f.String("origin", "", "canonical HTTPS origin")
	cert := f.String("cert", "", "TLS certificate")
	key := f.String("key", "", "TLS private key")
	file := f.String("targets", "", "approved operations")
	if args[0] != "serve" || f.Parse(args[1:]) != nil || f.NArg() != 0 || *origin == "" || *cert == "" || *key == "" {
		return usage
	}
	if err := validateTLSBind(*addr, *origin, *remote); err != nil {
		return err
	}
	if !private(*key, false) {
		return errors.New("use a private 0600 TLS key")
	}
	pair, err := tls.LoadX509KeyPair(*cert, *key)
	if err != nil {
		return errors.New("cannot load TLS certificate and key")
	}
	s, err := openService(*dir, *origin)
	if err != nil {
		return err
	}
	defer s.db.Close()
	if *digest != "" {
		if err := s.loadBearer(*digest); err != nil {
			return err
		}
	}
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if *file != "" {
		info, err := os.Lstat(*file)
		if err != nil || !info.Mode().IsRegular() || info.Mode().Perm()&0022 != 0 || info.Size() > 65536 {
			return errors.New("invalid target file")
		}
		input, err := os.Open(*file)
		if err != nil {
			return errors.New("cannot open target file")
		}
		data, err := io.ReadAll(io.LimitReader(input, 65537))
		input.Close()
		if err != nil {
			return errors.New("cannot read target file")
		}
		if err := s.configure(data); err != nil {
			return err
		}
	}
	return s.listen(ctx, *addr, *local, pair)
}

func validateTLSBind(addr, origin string, remote bool) error {
	bind, err := netip.ParseAddrPort(addr)
	if err != nil || bind.String() != addr || bind.Port() == 0 || bind.Addr().Is4In6() || bind.Addr().Zone() != "" {
		return errors.New("use a numeric TLS address and port")
	}
	if !validOrigin(origin) {
		return errors.New("canonical HTTPS origin required")
	}
	if bind.Addr().IsLoopback() {
		return nil
	}
	if !remote {
		return errors.New("only a loopback TLS listener is allowed without -allow-remote")
	}
	if !bind.Addr().IsGlobalUnicast() {
		return errors.New("use a specific unicast TLS address, not a wildcard")
	}
	u, _ := url.Parse(origin)
	host := u.Hostname()
	if ip := net.ParseIP(host); host == "localhost" || strings.HasSuffix(host, ".localhost") || (ip != nil && !ip.IsGlobalUnicast()) {
		return errors.New("remote TLS requires a non-local origin")
	}
	return nil
}

func webServer(addr string, handler http.Handler) *http.Server {
	srv := &http.Server{
		Addr: addr, Handler: handler, Protocols: new(http.Protocols),
		ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 10 * time.Second,
		WriteTimeout: 50 * time.Second, IdleTimeout: 45 * time.Second,
		MaxHeaderBytes: 16384, ErrorLog: log.New(io.Discard, "", 0),
	}
	srv.Protocols.SetHTTP1(true)
	return srv
}

const shutdownTimeout = 55 * time.Second

func (s *service) listen(ctx context.Context, addr, local string, pair tls.Certificate) error {
	return s.listenWith(ctx, addr, local, pair, net.Listen, os.Stdout)
}

func (s *service) listenWith(ctx context.Context, addr, local string, pair tls.Certificate,
	bind func(string, string) (net.Listener, error), out io.Writer) error {
	// Reserve both sockets before accepting traffic. A local bind failure must
	// never leave a partially started service or enable anonymous HTTPS access.
	hosted := webServer(addr, s)
	hosted.TLSConfig = &tls.Config{Certificates: []tls.Certificate{pair}, MinVersion: tls.VersionTLS12}
	servers := []*http.Server{hosted}
	if local != "" {
		handler, err := s.localHandler(local)
		if err != nil {
			return err
		}
		servers = append(servers, webServer(local, handler))
	}
	var listeners []net.Listener
	for _, srv := range servers {
		if ctx.Err() != nil {
			break
		}
		ln, err := bind("tcp", srv.Addr)
		if err != nil {
			return err
		}
		defer ln.Close()
		listeners = append(listeners, ln)
	}
	// A signal may have arrived during configuration or the final bind.
	if ctx.Err() != nil {
		drain, stop := context.WithTimeout(context.Background(), shutdownTimeout)
		defer stop()
		return s.stop(drain)
	}
	done := make(chan error, len(servers))
	for i, srv := range servers {
		limit := 64
		if len(servers) > 1 {
			limit = []int{48, 16}[i]
		}
		ln := netutil.LimitListener(listeners[i], limit)
		go func() {
			if srv == hosted {
				done <- srv.ServeTLS(ln, "", "")
			} else {
				done <- srv.Serve(ln)
			}
		}()
	}
	if ctx.Err() == nil {
		fmt.Fprintln(out, "CheckNetwork authenticated HTTPS:", addr, "approved operations:", len(s.catalog), "API Bearer:", s.bearerDigest != nil)
		if local != "" {
			fmt.Fprintln(out, "Local only (no login, never proxy): http://"+local)
		}
	}
	remaining := len(servers)
	var err error
	select {
	case err = <-done:
		remaining--
	case <-ctx.Done():
	}
	drain, stop := context.WithTimeout(context.Background(), shutdownTimeout)
	defer stop()
	shutdown := make(chan error, len(servers))
	for _, srv := range servers {
		go func() {
			failure := srv.Shutdown(drain)
			if failure != nil {
				_ = srv.Close()
			}
			shutdown <- failure
		}()
	}
	for range servers {
		err = errors.Join(err, <-shutdown)
	}
	for range remaining {
		if result := <-done; !errors.Is(result, http.ErrServerClosed) {
			err = errors.Join(err, result)
		}
	}
	return errors.Join(err, s.stop(drain))
}
