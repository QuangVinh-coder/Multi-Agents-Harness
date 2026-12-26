package sessionmanager

import (
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"maps"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

// terminalLaunchPlaces are all functions of the app that start a program in a terminal, and why each of them leaves no worker
// without its write check. A chat needs no such list: every driver asks CheckChatLaunch.
var terminalLaunchPlaces = map[string]string{
	"sessionmanager launchSpawn":                            "calls confineWrites and prepareWorkspace",
	"sessionmanager relaunchSessionWithPolicyAndGeneration": "calls confineWrites and prepareWorkspace",
	"review launchReviewerTerminalWithMode":                 "starts a reviewer, which cannot write",
	"shellterm openTerminal":                                "starts a shell of the user, not an agent",
}

// launchPlacesIn names the functions of a source file that put a terminal launch together.
func launchPlacesIn(file *ast.File) []string {
	var places []string
	for _, declaration := range file.Decls {
		function, isFunction := declaration.(*ast.FuncDecl)
		if !isFunction {
			continue
		}
		startsTerminal := false
		ast.Inspect(function, func(node ast.Node) bool {
			literal, isLiteral := node.(*ast.CompositeLit)
			if !isLiteral {
				return true
			}
			typeName, isImported := literal.Type.(*ast.SelectorExpr)
			if isImported && typeName.Sel.Name == "RuntimeConfig" {
				startsTerminal = true
			}
			return true
		})
		if startsTerminal {
			places = append(places, file.Name.Name+" "+function.Name.Name)
		}
	}
	return places
}

// A new place that starts an agent in a terminal must not skip the write check unnoticed. This test turns red for it, until
// somebody has made sure of the check and written the place into the list above.
func TestEveryPlaceThatStartsATerminalIsKnown(test *testing.T) {
	found := map[string]string{}
	walkError := filepath.WalkDir("..", func(path string, entry fs.DirEntry, walkError error) error {
		if walkError != nil || entry.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return walkError
		}
		file, parseError := parser.ParseFile(token.NewFileSet(), path, nil, parser.SkipObjectResolution)
		if parseError != nil {
			return parseError
		}
		for _, place := range launchPlacesIn(file) {
			found[place] = path
		}
		return nil
	})
	if walkError != nil {
		test.Fatal(walkError)
	}
	for place, path := range found {
		if _, isKnown := terminalLaunchPlaces[place]; !isKnown {
			test.Errorf("%s in %s starts a program in a terminal. Does a worker's agent get its write check there?", place, path)
		}
	}
	for _, place := range slices.Sorted(maps.Keys(terminalLaunchPlaces)) {
		if found[place] == "" {
			test.Errorf("%s starts no terminal any more; take it out of the list", place)
		}
	}
}

func TestANewPlaceThatStartsATerminalIsFound(test *testing.T) {
	const source = `package shortcuts
func startAgentQuickly() { runtime.Create(requestContext, ports.RuntimeConfig{Argv: argv}) }
func nameAgent() string { return "agent" }`
	file, parseError := parser.ParseFile(token.NewFileSet(), "shortcuts.go", source, parser.SkipObjectResolution)
	if parseError != nil {
		test.Fatal(parseError)
	}
	if places := launchPlacesIn(file); !slices.Equal(places, []string{"shortcuts startAgentQuickly"}) {
		test.Errorf("the places are %v", places)
	}
}
