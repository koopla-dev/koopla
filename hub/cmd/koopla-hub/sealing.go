package main

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"log/slog"
	"os"
	"runtime"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// sealingKeySuffix makes --sealing-key-file's default from --db's: the key
// sits beside the database, on the same volume (ADR-0030 §3).
const sealingKeySuffix = ".key"

// malformedKeyError reports a sealing key file the hub can't read as a key.
// It is a bad flag value, as an unknown flag is: the hub exits 2.
type malformedKeyError struct {
	path string
}

func (e *malformedKeyError) Error() string {
	return fmt.Sprintf("%s is not a sealing key: %v", e.path, domain.ErrSealingKeyMalformed)
}

func (e *malformedKeyError) Unwrap() error { return domain.ErrSealingKeyMalformed }

// loadSealingKey reads the sealing key at path, or creates it there from
// random when the file is missing: with O_EXCL, so two hubs starting on one
// volume never overwrite each other's, and mode 0600. It logs the path of a
// key it creates once, and warns about a file group or others can read
// (ADR-0030 §3). A file that isn't a key fails with a *malformedKeyError.
func loadSealingKey(path string, random io.Reader, log *slog.Logger) (domain.SealingKey, error) {
	text, err := os.ReadFile(path) //nolint:gosec // G304: the operator names the key file with --sealing-key-file
	if errors.Is(err, fs.ErrNotExist) {
		key, created, err := createSealingKey(path, random)
		if err != nil || created {
			if created {
				log.Info("koopla-hub created its sealing key; back it up apart from the database", "file", path)
			}
			return key, err
		}
		// Another process created it first: read theirs.
		text, err = os.ReadFile(path) //nolint:gosec // G304: as above
		if err != nil {
			return domain.SealingKey{}, err
		}
	} else if err != nil {
		return domain.SealingKey{}, err
	}
	key, err := domain.ParseSealingKey(text)
	if err != nil {
		return domain.SealingKey{}, &malformedKeyError{path: path}
	}
	warnIfReadable(path, log)
	return key, nil
}

// createSealingKey writes a new key to path, which must not exist. created
// is false when another process created it first.
func createSealingKey(path string, random io.Reader) (key domain.SealingKey, created bool, err error) {
	var raw [domain.SealingKeyBytes]byte
	if _, err := io.ReadFull(random, raw[:]); err != nil {
		return domain.SealingKey{}, false, fmt.Errorf("draw a sealing key: %w", err)
	}
	key = domain.NewSealingKey(raw)
	f, err := os.OpenFile(path, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600) //nolint:gosec // G304: the operator names the key file with --sealing-key-file
	if errors.Is(err, fs.ErrExist) {
		return domain.SealingKey{}, false, nil
	}
	if err != nil {
		return domain.SealingKey{}, false, err
	}
	_, err = f.Write(key.Text())
	if err == nil {
		err = f.Sync()
	}
	err = errors.Join(err, f.Close())
	if err != nil {
		// A partial file would stop the next start as malformed.
		return domain.SealingKey{}, false, errors.Join(fmt.Errorf("write the sealing key %s: %w", path, err), os.Remove(path))
	}
	return key, true, nil
}

// warnIfReadable logs a warning when group or others may read the key file.
// Windows has no such mode bits.
func warnIfReadable(path string, log *slog.Logger) {
	if runtime.GOOS == "windows" {
		return
	}
	info, err := os.Stat(path)
	if err == nil && info.Mode().Perm()&0o044 != 0 {
		log.Warn("the sealing key file can be read by other users; chmod 600 it", "file", path, "mode", info.Mode().Perm().String())
	}
}
