// Package smtp sends the hub's email through the SMTP server its operator
// set up: an invite, and the email channel's notifications (ADR-0038 §6). It
// implements core.Mailer and core.NotificationSender. The server is the
// self-hoster's own, named in KOOPLA_SMTP_URL, so it adds no infrastructure
// of ours and is not held to the address rules of transport/egress.
package smtp

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"net/url"
	"strings"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// Timeout is how long one message may take, from dialing to the server's
// acceptance.
const Timeout = 30 * time.Second

// Options configure a Sender.
type Options struct {
	// URL is smtp://[user:password@]host[:port], which starts with STARTTLS
	// (port 587 unless named), or smtps://…, which is TLS from the first
	// byte (port 465). Empty means no server: Configured is false.
	URL string
	// From is the address messages come from. It is required with a URL.
	From string
	// TLS is the TLS configuration, for tests. Nil means the system's roots
	// and the server's host name.
	TLS *tls.Config
	// Now is the clock messages are dated at. Nil means time.Now.
	Now func() time.Time
}

// Sender sends mail. It is safe for concurrent use.
type Sender struct {
	configured bool
	implicit   bool // smtps: TLS from the first byte
	host, addr string
	auth       smtp.Auth
	from       mail.Address
	tls        *tls.Config
	now        func() time.Time
}

// InvalidOptionsError reports a KOOPLA_SMTP_URL or KOOPLA_SMTP_FROM the hub
// can't use.
type InvalidOptionsError struct{ Reason string }

func (e *InvalidOptionsError) Error() string { return e.Reason }

// New returns a Sender, or an *InvalidOptionsError for a URL that isn't
// smtp:// or smtps:// with a host, or a From that isn't an address.
func New(opts Options) (*Sender, error) {
	now := opts.Now
	if now == nil {
		now = time.Now
	}
	if opts.URL == "" {
		return &Sender{now: now}, nil
	}
	u, err := url.Parse(opts.URL)
	switch {
	case err != nil || u.Hostname() == "":
		return nil, &InvalidOptionsError{Reason: "KOOPLA_SMTP_URL must look like smtp://mail.example.com:587, with the user and password in front of the host when it needs them"}
	case u.Scheme != "smtp" && u.Scheme != "smtps":
		return nil, &InvalidOptionsError{Reason: "KOOPLA_SMTP_URL starts with smtp:// (STARTTLS) or smtps:// (TLS)"}
	}
	from, err := mail.ParseAddress(opts.From)
	if err != nil {
		return nil, &InvalidOptionsError{Reason: "KOOPLA_SMTP_FROM must be an address, such as koopla@example.com"}
	}
	s := &Sender{
		configured: true, implicit: u.Scheme == "smtps", host: u.Hostname(), from: *from, tls: opts.TLS, now: now,
	}
	port := u.Port()
	if port == "" {
		port = map[bool]string{true: "465", false: "587"}[s.implicit]
	}
	s.addr = net.JoinHostPort(s.host, port)
	if user := u.User; user != nil {
		password, _ := user.Password()
		s.auth = smtp.PlainAuth("", user.Username(), password, s.host)
	}
	return s, nil
}

// Configured reports whether the hub has an SMTP server to send through.
func (s *Sender) Configured() bool { return s.configured }

// From is the address messages come from, or "" without a server.
func (s *Sender) From() string {
	if !s.configured {
		return ""
	}
	return s.from.Address
}

// SendInvite emails an invite's link to one address.
func (s *Sender) SendInvite(ctx context.Context, to string, invite domain.InviteMail) error {
	msg := s.message(domain.InviteSubject(invite), domain.InviteBody(invite), "<"+to+">")
	return s.send(ctx, []string{to}, msg)
}

// Send emails a notification to its recipients: one message, with every
// recipient on the envelope and none in the headers, so members don't see
// each other's addresses.
func (s *Sender) Send(ctx context.Context, to domain.NotificationTarget, n domain.Notification) error {
	msg := s.message(n.Subject(to.Hub), n.EmailBody(to.Hub, to.PublicURL), "undisclosed-recipients:;")
	return s.send(ctx, to.Recipients, msg)
}

// message builds the message: plain text in UTF-8, quoted-printable.
func (s *Sender) message(subject, body, to string) []byte {
	var b bytes.Buffer
	header := func(name, value string) { b.WriteString(name + ": " + value + "\r\n") }
	header("From", s.from.String())
	header("To", to)
	header("Subject", mime.QEncoding.Encode("utf-8", subject))
	header("Date", s.now().UTC().Format(time.RFC1123Z))
	header("Message-ID", fmt.Sprintf("<%d.%s>", s.now().UnixNano(), s.from.Address))
	header("MIME-Version", "1.0")
	header("Content-Type", "text/plain; charset=utf-8")
	header("Content-Transfer-Encoding", "quoted-printable")
	b.WriteString("\r\n")
	w := quotedprintable.NewWriter(&b)
	_, _ = w.Write([]byte(strings.ReplaceAll(body, "\n", "\r\n")))
	_ = w.Close()
	return b.Bytes()
}

// send delivers msg to recipients. It fails with an error wrapping
// domain.ErrMailRefused when the server answered and refused, and with any
// other error when it couldn't be reached or didn't offer what a safe
// delivery needs.
func (s *Sender) send(ctx context.Context, recipients []string, msg []byte) error {
	if !s.configured {
		return domain.ErrEmailNotConfigured
	}
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	conn, err := s.dial(ctx)
	if err != nil {
		return fmt.Errorf("smtp: reach the server: %w", err)
	}
	if deadline, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(deadline)
	}
	client, err := smtp.NewClient(conn, s.host)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("smtp: greeting: %w", refusal(err))
	}
	defer func() { _ = client.Close() }()
	if err := s.session(client, recipients, msg); err != nil {
		return err
	}
	return nil
}

func (s *Sender) dial(ctx context.Context) (net.Conn, error) {
	var d net.Dialer
	conn, err := d.DialContext(ctx, "tcp", s.addr)
	if err != nil || !s.implicit {
		return conn, err
	}
	secured := tls.Client(conn, s.tlsConfig())
	if err := secured.HandshakeContext(ctx); err != nil {
		_ = conn.Close()
		return nil, err
	}
	return secured, nil
}

func (s *Sender) tlsConfig() *tls.Config {
	if s.tls != nil {
		return s.tls.Clone()
	}
	return &tls.Config{ServerName: s.host, MinVersion: tls.VersionTLS12}
}

func (s *Sender) session(c *smtp.Client, recipients []string, msg []byte) error {
	if err := c.Hello("koopla-hub"); err != nil {
		return fmt.Errorf("smtp: hello: %w", refusal(err))
	}
	if !s.implicit {
		if ok, _ := c.Extension("STARTTLS"); ok {
			if err := c.StartTLS(s.tlsConfig()); err != nil {
				return fmt.Errorf("smtp: STARTTLS: %w", err)
			}
		} else if !domain.LoopbackHost(s.host) {
			// A password and a message must not cross a network in the clear.
			return errors.New("smtp: the server doesn't offer STARTTLS")
		}
	}
	if s.auth != nil {
		if ok, _ := c.Extension("AUTH"); !ok {
			return errors.New("smtp: the server doesn't offer authentication")
		}
		if err := c.Auth(s.auth); err != nil {
			return fmt.Errorf("smtp: sign in: %w", refusal(err))
		}
	}
	if err := c.Mail(s.from.Address); err != nil {
		return fmt.Errorf("smtp: sender: %w", refusal(err))
	}
	for _, to := range recipients {
		if err := c.Rcpt(to); err != nil {
			return fmt.Errorf("smtp: recipient %s: %w", to, refusal(err))
		}
	}
	w, err := c.Data()
	if err != nil {
		return fmt.Errorf("smtp: data: %w", refusal(err))
	}
	if _, err := w.Write(msg); err != nil {
		return fmt.Errorf("smtp: write the message: %w", err)
	}
	if err := w.Close(); err != nil {
		return fmt.Errorf("smtp: the message: %w", refusal(err))
	}
	_ = c.Quit()
	return nil
}

// refusal wraps an error the server answered with, a reply code, so
// callers can tell a refusal from a server that couldn't be reached.
func refusal(err error) error {
	var reply *textproto.Error
	if errors.As(err, &reply) {
		return fmt.Errorf("%w: %w", domain.ErrMailRefused, err)
	}
	return err
}
