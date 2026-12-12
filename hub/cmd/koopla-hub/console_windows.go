//go:build windows

package main

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	kernel32              = windows.NewLazySystemDLL("kernel32.dll")
	getConsoleProcessList = kernel32.NewProc("GetConsoleProcessList")
	freeConsole           = kernel32.NewProc("FreeConsole")
)

// detachConsole closes the console window Windows opened for the hub at
// sign-in (ADR-0032 §2, §5): when the console belongs to this process
// alone, no one is reading it, so the hub frees it and the window closes. A
// hub run from a terminal shares that terminal's console and keeps it.
func detachConsole() {
	var pids [2]uint32
	n, _, _ := getConsoleProcessList.Call(uintptr(unsafe.Pointer(&pids[0])), uintptr(len(pids))) //nolint:gosec // G103: the documented way to pass a buffer to a system call
	if n == 1 {
		_, _, _ = freeConsole.Call()
	}
}
