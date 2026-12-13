package smtp_test

import (
	"bufio"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"math/big"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
	"github.com/koopla-dev/koopla/hub/internal/transport/smtp"
)

// received is one message the fake server took.
type received struct {
	from string
	to   []string
	data string
	user string // the AUTH PLAIN user name
}

// fakeServer is an in-process SMTP server: it offers STARTTLS (or speaks TLS
// from the start), takes AUTH PLAIN, and records each message. refuse names
// the recipients it answers 550 to.
type fakeServer struct {
	addr     string
	implicit bool
	refuse   map[string]bool
	cert     tls.Certificate
	client   *tls.Config

	mu   sync.Mutex
	mail []received
}

func newFakeServer(t *testing.T, implicit bool) *fakeServer {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "127.0.0.1"},
		NotBefore: time.Now().Add(-time.Hour), NotAfter: time.Now().Add(time.Hour),
		IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, KeyUsage: x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	s := &fakeServer{implicit: implicit, refuse: map[string]bool{}, cert: tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}}
	pool := x509.NewCertPool()
	leaf, _ := x509.ParseCertificate(der)
	pool.AddCert(leaf)
	s.client = &tls.Config{RootCAs: pool, ServerName: "127.0.0.1", MinVersion: tls.VersionTLS12}

	var lc net.ListenConfig
	ln, err := lc.Listen(t.Context(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	s.addr = ln.Addr().String()
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go s.serve(conn)
		}
	}()
	return s
}

func (s *fakeServer) serve(conn net.Conn) {
	defer func() { _ = conn.Close() }()
	cfg := &tls.Config{Certificates: []tls.Certificate{s.cert}, MinVersion: tls.VersionTLS12}
	secured := false
	if s.implicit {
		conn, secured = tls.Server(conn, cfg), true
	}
	r, w := bufio.NewReader(conn), func(line string) { _, _ = fmt.Fprintf(conn, "%s\r\n", line) }
	w("220 fake ESMTP")
	var cur received
	for {
		line, err := r.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		cmd, arg, _ := strings.Cut(line, " ")
		switch strings.ToUpper(cmd) {
		case "EHLO":
			w("250-fake")
			if !secured {
				w("250-STARTTLS")
			}
			w("250 AUTH PLAIN")
		case "STARTTLS":
			w("220 go ahead")
			conn, secured = tls.Server(conn, cfg), true
			r, w = bufio.NewReader(conn), func(line string) { _, _ = fmt.Fprintf(conn, "%s\r\n", line) }
		case "AUTH":
			_, payload, _ := strings.Cut(arg, " ")
			plain, _ := base64.StdEncoding.DecodeString(payload)
			parts := strings.Split(string(plain), "\x00")
			if len(parts) == 3 && parts[2] == "pw" {
				cur.user = parts[1]
				w("235 ok")
			} else {
				w("535 no")
			}
		case "MAIL":
			cur.from = strings.Trim(strings.TrimPrefix(strings.ToUpper(arg)[:0]+arg, "FROM:"), "<>")
			w("250 ok")
		case "RCPT":
			to := strings.Trim(strings.TrimPrefix(arg, "TO:"), "<>")
			if s.refuse[to] {
				w("550 no such user")
				continue
			}
			cur.to = append(cur.to, to)
			w("250 ok")
		case "DATA":
			w("354 go")
			var b strings.Builder
			for {
				l, err := r.ReadString('\n')
				if err != nil || l == ".\r\n" {
					break
				}
				b.WriteString(l)
			}
			cur.data = b.String()
			s.mu.Lock()
			s.mail = append(s.mail, cur)
			s.mu.Unlock()
			cur = received{user: cur.user}
			w("250 queued")
		case "QUIT":
			w("221 bye")
			return
		default:
			w("502 what")
		}
	}
}

func (s *fakeServer) messages() []received {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]received(nil), s.mail...)
}

// decode returns a message's headers and its decoded body.
func decode(t *testing.T, data string) (mail.Header, string) {
	t.Helper()
	msg, err := mail.ReadMessage(strings.NewReader(data))
	if err != nil {
		t.Fatalf("the message doesn't parse: %v\n%s", err, data)
	}
	body, err := io.ReadAll(quotedprintable.NewReader(msg.Body))
	if err != nil {
		t.Fatal(err)
	}
	return msg.Header, strings.ReplaceAll(string(body), "\r\n", "\n")
}

var sentAt = time.Date(2026, 12, 13, 9, 0, 0, 0, time.UTC)

func sender(t *testing.T, s *fakeServer, scheme string) *smtp.Sender {
	t.Helper()
	out, err := smtp.New(smtp.Options{URL: scheme + "://alice:pw@" + s.addr, From: "Koopla <koopla@acme.io>", TLS: s.client, Now: func() time.Time { return sentAt }})
	if err != nil {
		t.Fatal(err)
	}
	return out
}

func TestInviteOverSTARTTLS(t *testing.T) {
	t.Parallel()
	server := newFakeServer(t, false)
	invite := domain.InviteMail{
		Hub: "hub.local", Link: "https://hub.acme.internal/invite#kpl_inv_abc", Role: domain.RoleEditor, InvitedBy: "Alex N.",
		ExpiresAt: sentAt.Add(7 * 24 * time.Hour),
	}
	if err := sender(t, server, "smtp").SendInvite(t.Context(), "mira@acme.io", invite); err != nil {
		t.Fatal(err)
	}
	got := server.messages()
	if len(got) != 1 || got[0].from != "koopla@acme.io" || len(got[0].to) != 1 || got[0].to[0] != "mira@acme.io" || got[0].user != "alice" {
		t.Fatalf("messages = %+v, want one from koopla to mira, signed in as alice", got)
	}
	header, body := decode(t, got[0].data)
	if subject, _ := new(mime.WordDecoder).DecodeHeader(header.Get("Subject")); subject != "You're invited to hub.local on Koopla" {
		t.Errorf("subject = %q", subject)
	}
	if header.Get("From") != `"Koopla" <koopla@acme.io>` || !strings.Contains(header.Get("Content-Type"), "utf-8") {
		t.Errorf("headers = From %q, Content-Type %q", header.Get("From"), header.Get("Content-Type"))
	}
	if want := domain.InviteBody(invite); body != want {
		t.Errorf("body = %q, want %q", body, want)
	}
}

// TestNotificationHidesRecipients: one message for every owner and editor,
// each on the envelope, and none of them in the headers.
func TestNotificationHidesRecipients(t *testing.T) {
	t.Parallel()
	server := newFakeServer(t, true)
	previous := "3.0.2"
	n := domain.NewContractBroke("ntf_x", sentAt, domain.ContractBrokeData{App: "budget", Version: "3.1.0", Previous: &previous, Paused: []domain.RuleID{"sync-rows"}, Findings: 2})
	to := domain.NotificationTarget{Channel: domain.ChannelEmail, Recipients: []string{"ana@acme.io", "bo@acme.io"}, Hub: "hub.local", PublicURL: "https://hub.acme.internal"}
	if err := sender(t, server, "smtps").Send(t.Context(), to, n); err != nil {
		t.Fatal(err)
	}
	got := server.messages()
	if len(got) != 1 || strings.Join(got[0].to, ",") != "ana@acme.io,bo@acme.io" {
		t.Fatalf("messages = %+v, want one to both", got)
	}
	if strings.Contains(got[0].data, "ana@acme.io") || strings.Contains(got[0].data, "bo@acme.io") {
		t.Errorf("a recipient is in the headers or the body:\n%s", got[0].data)
	}
	header, body := decode(t, got[0].data)
	if header.Get("To") != "undisclosed-recipients:;" {
		t.Errorf("To = %q", header.Get("To"))
	}
	if body != n.EmailBody("hub.local", "https://hub.acme.internal") {
		t.Errorf("body = %q", body)
	}
	if subject, _ := new(mime.WordDecoder).DecodeHeader(header.Get("Subject")); subject != "[hub.local] budget v3.1.0 breaks 1 rule" {
		t.Errorf("subject = %q", subject)
	}
}

func TestRefusedAndUnreachable(t *testing.T) {
	t.Parallel()
	server := newFakeServer(t, false)
	server.refuse["gone@acme.io"] = true
	err := sender(t, server, "smtp").SendInvite(t.Context(), "gone@acme.io", domain.InviteMail{Hub: "h", Link: "l", ExpiresAt: sentAt})
	if !errors.Is(err, domain.ErrMailRefused) {
		t.Errorf("a refused recipient: error = %v, want ErrMailRefused", err)
	}

	// A wrong password is the server answering, too.
	wrong, err := smtp.New(smtp.Options{URL: "smtp://alice:nope@" + server.addr, From: "koopla@acme.io", TLS: server.client})
	if err != nil {
		t.Fatal(err)
	}
	if err := wrong.SendInvite(t.Context(), "mira@acme.io", domain.InviteMail{Hub: "h", Link: "l", ExpiresAt: sentAt}); !errors.Is(err, domain.ErrMailRefused) {
		t.Errorf("a wrong password: error = %v, want ErrMailRefused", err)
	}

	// A port nobody listens on is not a refusal.
	dead, err := smtp.New(smtp.Options{URL: "smtp://127.0.0.1:1", From: "koopla@acme.io"})
	if err != nil {
		t.Fatal(err)
	}
	if err := dead.SendInvite(t.Context(), "mira@acme.io", domain.InviteMail{Hub: "h", Link: "l", ExpiresAt: sentAt}); err == nil || errors.Is(err, domain.ErrMailRefused) {
		t.Errorf("an unreachable server: error = %v, want one that isn't a refusal", err)
	}
}

func TestOptions(t *testing.T) {
	t.Parallel()
	none, err := smtp.New(smtp.Options{})
	if err != nil || none.Configured() || none.From() != "" {
		t.Errorf("no URL: %+v, %v, want an unconfigured sender", none, err)
	}
	if err := none.SendInvite(t.Context(), "a@b.io", domain.InviteMail{}); !errors.Is(err, domain.ErrEmailNotConfigured) {
		t.Errorf("sending without a server: error = %v", err)
	}
	for name, opts := range map[string]smtp.Options{
		"a web address":  {URL: "https://mail.example.com", From: "a@b.io"},
		"no host":        {URL: "smtp://", From: "a@b.io"},
		"a bad From":     {URL: "smtp://mail.example.com", From: "nope"},
		"no From":        {URL: "smtp://mail.example.com"},
		"a nonsense URL": {URL: "smtp://[::1", From: "a@b.io"},
		"another scheme": {URL: "imap://mail.example.com", From: "a@b.io"},
		"a blank scheme": {URL: "://mail.example.com", From: "a@b.io"},
	} {
		_, err := smtp.New(opts)
		var invalid *smtp.InvalidOptionsError
		if !errors.As(err, &invalid) {
			t.Errorf("%s: error = %v, want *InvalidOptionsError", name, err)
		}
	}
	ok, err := smtp.New(smtp.Options{URL: "smtps://mail.example.com", From: "Koopla <koopla@example.com>"})
	if err != nil || !ok.Configured() || ok.From() != "koopla@example.com" {
		t.Errorf("a valid setup: %v, from %q", err, ok.From())
	}
}
