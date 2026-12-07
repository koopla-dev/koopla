package mcp

import (
	"bufio"
	"bytes"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
)

// A stdio server's stderr is its log (ADR-0025 §2).
const (
	// maxLine is how much of a stderr line is kept and logged.
	maxLine = 1024
	// keptLines is how many of the last lines are kept, to log when the
	// server exits unasked.
	keptLines = 50
)

// stderrLog reads a stdio server's stderr: each line to the log at Debug,
// cut to maxLine bytes, and the last keptLines kept.
type stderrLog struct {
	mu    sync.Mutex
	lines []string
	done  chan struct{}
}

func newStderrLog() *stderrLog { return &stderrLog{done: make(chan struct{})} }

// read reads r until it ends, then closes done.
func (l *stderrLog) read(r io.Reader, log *slog.Logger) {
	defer close(l.done)
	br := bufio.NewReaderSize(r, maxLine)
	var line []byte
	for {
		chunk, err := br.ReadSlice('\n')
		if len(line) < maxLine {
			line = append(line, chunk[:min(len(chunk), maxLine-len(line))]...)
		}
		if errors.Is(err, bufio.ErrBufferFull) {
			continue
		}
		if len(line) > 0 && (err == nil || len(bytes.TrimSpace(line)) > 0) {
			l.add(string(line), log)
		}
		line = line[:0]
		if err != nil {
			return
		}
	}
}

func (l *stderrLog) add(raw string, log *slog.Logger) {
	text := strings.ToValidUTF8(strings.TrimRight(cut(raw, maxLine), "\r\n"), "\uFFFD")
	log.Debug("mcp server stderr", "line", text)
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, text)
	if len(l.lines) > keptLines {
		l.lines = l.lines[len(l.lines)-keptLines:]
	}
}

// tail returns the last lines read, oldest first.
func (l *stderrLog) tail() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}
