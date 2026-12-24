// Windows console entry for a user-installed ACM release.
package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"strings"
)

var revisionPattern = regexp.MustCompile(`^[0-9a-f]{40}\n$`)

func run(args []string) (int, error) {
	self, err := os.Executable()
	if err != nil {
		return 2, err
	}
	root := filepath.Dir(filepath.Dir(self))
	short := filepath.Join(os.Getenv("USERPROFILE"), ".local", "bin", "acm.exe")
	if filepath.IsAbs(short) && strings.EqualFold(self, short) {
		local := os.Getenv("LOCALAPPDATA")
		if !filepath.IsAbs(local) {
			return 2, errors.New("A local Windows application data directory is required")
		}
		root = filepath.Join(local, "acm-program")
	}
	inUse, err := os.CreateTemp(root, fmt.Sprintf(".running-%d-", os.Getpid()))
	if err != nil {
		return 2, errors.New("Cannot open the ACM program directory")
	}
	defer os.Remove(inUse.Name())
	if err := inUse.Close(); err != nil {
		return 2, err
	}
	if _, err := os.Lstat(filepath.Join(root, ".cleanup-lock")); !errors.Is(err, os.ErrNotExist) {
		return 2, errors.New("ACM program cleanup is in progress")
	}
	revision, err := os.ReadFile(filepath.Join(root, "current"))
	if errors.Is(err, os.ErrNotExist) {
		return 2, errors.New("ACM is inactive. Run the package installer to activate a release")
	}
	if err != nil || !revisionPattern.Match(revision) {
		return 2, errors.New("Cannot read the active ACM release")
	}

	// Search absolute PATH entries only. The current project is not an
	// implicit runtime discovery location.
	var node string
	for _, dir := range filepath.SplitList(os.Getenv("PATH")) {
		if filepath.IsAbs(dir) {
			file := filepath.Join(dir, "node.exe")
			if info, err := os.Stat(file); err == nil && info.Mode().IsRegular() {
				node = file
				break
			}
		}
	}
	if node == "" {
		return 2, errors.New("Node.js x64 22.15 or later is required on PATH")
	}
	entry := filepath.Join(root, "releases", strings.TrimSpace(string(revision)), "bin", "acm.mjs")
	cmd := exec.Command(node, append([]string{entry}, args...)...)
	cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr

	// The console already delivers Ctrl+C to the child. Keep waiting for
	// its exit code. Never forward a second console event.
	interrupts := make(chan os.Signal, 1)
	signal.Notify(interrupts, os.Interrupt)
	defer signal.Stop(interrupts)
	if err := cmd.Run(); err != nil {
		if exit, ok := err.(*exec.ExitError); ok {
			return exit.ExitCode(), nil
		}
		return 2, err
	}
	return 0, nil
}

func main() {
	code, err := run(os.Args[1:])
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
	}
	os.Exit(code)
}
