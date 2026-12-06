// Command koopla-hub runs the Koopla hub.
//
// In P0 it only reports its version. It is the one package that wires the
// hub's adapters together once they exist (ADR-0001 §2).
package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
)

// version is set at release time with -ldflags "-X main.version=...".
var version = "dev"

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr))
}

// run parses args and returns the process exit code.
func run(args []string, stdout, stderr io.Writer) int {
	flags := flag.NewFlagSet("koopla-hub", flag.ContinueOnError)
	flags.SetOutput(stderr)
	showVersion := flags.Bool("version", false, "print the version and exit")

	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return 0
		}
		return 2
	}
	if !*showVersion || flags.NArg() > 0 {
		flags.Usage()
		return 2
	}

	if _, err := fmt.Fprintf(stdout, "koopla-hub %s\n", version); err != nil {
		return 1
	}
	return 0
}
