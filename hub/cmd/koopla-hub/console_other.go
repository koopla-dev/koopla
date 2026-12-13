//go:build !windows

package main

// detachConsole does nothing outside Windows: a login item there has no
// console window to close.
func detachConsole() {}
