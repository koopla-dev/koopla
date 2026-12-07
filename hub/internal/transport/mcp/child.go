package mcp

import (
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"syscall"
	"time"

	"github.com/koopla-dev/koopla/hub/internal/domain"
)

// child is one running stdio server process. The hub owns its pipes as
// files, so Wait never closes stdout before the last answer is read, and
// the exit status is known for the log.
type child struct {
	cmd    *exec.Cmd
	stdin  *os.File // the hub writes requests here
	stdout *os.File // and reads answers here
	stderr *stderrLog
	exited chan struct{}
	// waitErr is Wait's error, set before exited closes.
	waitErr error
}

// startChild starts conf's command directly, with no shell, in its cwd and
// with env as its whole environment.
func startChild(conf domain.MCPServer, env []string, log *slog.Logger) (*child, error) {
	stdinR, stdinW, err := os.Pipe()
	if err != nil {
		return nil, err
	}
	stdoutR, stdoutW, err := os.Pipe()
	if err != nil {
		closeAll(stdinR, stdinW)
		return nil, err
	}
	stderrR, stderrW, err := os.Pipe()
	if err != nil {
		closeAll(stdinR, stdinW, stdoutR, stdoutW)
		return nil, err
	}

	cmd := exec.Command(conf.Command, conf.Args...) //nolint:gosec,noctx // G204: the operator's MCP config names the command, and only the operator writes it (ADR-0025 §2); the child outlives any one context and is stopped by stop
	cmd.Dir, cmd.Env = conf.Cwd, env
	cmd.Stdin, cmd.Stdout, cmd.Stderr = stdinR, stdoutW, stderrW
	err = cmd.Start()
	// The child holds its own ends now, or failed to start.
	closeAll(stdinR, stdoutW, stderrW)
	if err != nil {
		closeAll(stdinW, stdoutR, stderrR)
		return nil, fmt.Errorf("start %s: %w", conf.Command, err)
	}

	c := &child{cmd: cmd, stdin: stdinW, stdout: stdoutR, stderr: newStderrLog(), exited: make(chan struct{})}
	go func() {
		c.stderr.read(stderrR, log)
		_ = stderrR.Close()
	}()
	go func() {
		c.waitErr = cmd.Wait()
		close(c.exited)
	}()
	return c, nil
}

// stop ends the process as MCP's stdio transport says: close its stdin,
// wait grace, send SIGTERM, wait grace again, then kill it. On Windows,
// which has no SIGTERM, the kill comes grace after stdin closes. It returns
// once the process has exited, and closes the hub's ends of its pipes.
func (c *child) stop(grace time.Duration) {
	_ = c.stdin.Close()
	if !c.waitExit(grace) {
		if err := c.cmd.Process.Signal(syscall.SIGTERM); err == nil {
			c.waitExit(grace)
		}
	}
	select {
	case <-c.exited:
	default:
		_ = c.cmd.Process.Kill()
		<-c.exited
	}
	_ = c.stdout.Close()
}

// waitExit reports whether the process exits within d.
func (c *child) waitExit(d time.Duration) bool {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-c.exited:
		return true
	case <-t.C:
		return false
	}
}

// waitStderr waits up to d for the rest of stderr, which ends when the
// process and any child holding it have exited.
func (c *child) waitStderr(d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-c.stderr.done:
	case <-t.C:
	}
}

// status says how the process ended, for the log. Call it after exited.
func (c *child) status() string {
	var exit *exec.ExitError
	switch {
	case c.waitErr == nil:
		return "exit status 0"
	case errors.As(c.waitErr, &exit):
		return exit.Error()
	default:
		return c.waitErr.Error()
	}
}

func closeAll(files ...*os.File) {
	for _, f := range files {
		_ = f.Close()
	}
}
