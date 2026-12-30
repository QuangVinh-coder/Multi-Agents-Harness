package harnessloop

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"

	"github.com/aoagents/agent-orchestrator/backend/internal/secretredact"
)

// devVarsMaxDepth is how many folders below the project a .dev.vars file can be.
const devVarsMaxDepth = 3

var (
	devVarsSkippedDirs = map[string]bool{".git": true, "node_modules": true, "target": true, "dist": true, ".wrangler": true}
	// devVarsEntry matches NAME=value or NAME: value the way dotenv files write
	// it. Only a quoted value can span lines.
	devVarsEntry = regexp.MustCompile("(?m)^[ \t]*(?:export[ \t]+)?([\\w.-]+)(?:[ \t]*=|:[ \t])[ \t]*" +
		"(?:(?:'((?:\\\\'|[^'])*)'|\"((?:\\\\\"|[^\"])*)\"|`((?:\\\\`|[^`])*)`)[ \t]*(?:#.*)?$|(.*))")
	devVarsEscapes = strings.NewReplacer(`\n`, "\n", `\r`, "\r", `\t`, "\t", `\"`, `"`, `\\`, `\`)
)

// FindDevVarsFiles returns the .dev.vars files of a project. It looks neither
// far down nor into folders that tools generate, and reads several folders at
// the same time, so that it stays fast in a large project.
func FindDevVarsFiles(root string) []string {
	if strings.TrimSpace(root) == "" {
		return nil
	}
	var (
		files   []string
		mu      sync.Mutex
		readers sync.WaitGroup
		free    = make(chan struct{}, 8)
		read    func(dir string, depth int)
	)
	read = func(dir string, depth int) {
		folder, err := os.Open(dir)
		if err != nil {
			return
		}
		entries, _ := folder.ReadDir(-1) // os.ReadDir would also sort them
		_ = folder.Close()
		for _, entry := range entries {
			if !entry.IsDir() {
				if strings.EqualFold(entry.Name(), ".dev.vars") {
					mu.Lock()
					files = append(files, filepath.Join(dir, entry.Name()))
					mu.Unlock()
				}
				continue
			}
			if depth == devVarsMaxDepth || devVarsSkippedDirs[strings.ToLower(entry.Name())] {
				continue
			}
			path := filepath.Join(dir, entry.Name())
			select {
			case free <- struct{}{}:
				readers.Go(func() {
					read(path, depth+1)
					<-free
				})
			default:
				read(path, depth+1)
			}
		}
	}
	read(filepath.Clean(root), 0)
	readers.Wait()
	slices.Sort(files)
	return files
}

// devVarsSecrets returns the secret values in the .dev.vars files of a project.
// They serve to mask output only: the command reads the files on its own.
func devVarsSecrets(root string) ([]string, error) {
	var secrets []string
	for _, file := range FindDevVarsFiles(root) {
		data, err := os.ReadFile(file)
		if errors.Is(err, fs.ErrNotExist) {
			continue // a link that leads nowhere
		}
		if err != nil {
			return nil, err
		}
		text := strings.ReplaceAll(strings.TrimPrefix(string(data), "\ufeff"), "\r\n", "\n")
		for _, entry := range devVarsEntry.FindAllStringSubmatch(text, -1) {
			quoted, unquoted := entry[2]+entry[3]+entry[4], entry[5]
			// Tools disagree on whether a comment needs a blank before it.
			toBlank, _, _ := strings.Cut(strings.ReplaceAll(unquoted, "\t#", " #"), " #")
			toSign, _, _ := strings.Cut(unquoted, "#")
			for _, value := range []string{quoted, devVarsEscapes.Replace(entry[3]), toBlank, toSign} {
				value = strings.TrimSpace(value)
				if secretredact.LooksRandom(value) {
					secrets = append(secrets, value)
				}
				secrets = append(secrets, secretredact.EnvSecrets([]string{entry[1] + "=" + value})...)
			}
		}
	}
	return secrets, nil
}
