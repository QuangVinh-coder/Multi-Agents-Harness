package secretredact

import (
	"regexp"
	"strings"
)

// This file tells ordinary words and paths from random tokens.

// fileTypes are common extensions. Other letters after the last dot of a token
// only show where its line was cut.
var fileTypes = wordSet(`
	js mjs cjs jsx ts tsx map json css scss html htm xml svg png jpg jpeg gif ico webp pdf txt log md csv yml yaml toml lock ini cfg conf
	go py rb rs cs cpp java kt php sh ps cmd bat exe dll so pdb lib jar zip gz tgz tar tmp bak db sql wasm woff ttf pem crt key pub
	asset meta prefab unity`)

func wordSet(words string) map[string]bool {
	set := make(map[string]bool)
	for _, word := range strings.Fields(words) {
		set[word] = true
	}
	return set
}

// namedFolders matches a path whose folders have names as people choose them.
var namedFolders = regexp.MustCompile(`^(?:(?:\p{Lu}?\p{Ll}+(?:\p{Lu}\p{Ll}{2,})*|\p{Lu}+)(?:[-_.~0-9/]|$)|[-_.~0-9/])*$`)

// isFilePath reports a path with a root or a file extension. A Base64 token can
// hold slashes and even start with one, but it does not consist of names.
func isFilePath(value string) bool {
	path := strings.ReplaceAll(value, `\`, "/")
	root, _, inFolder := strings.Cut(path, "/")
	if len(root) == 2 && root[1] == ':' {
		return inFolder
	}
	rooted := strings.Trim(root, "~.") == ""
	return inFolder && (rooted || strings.Contains(path[strings.LastIndexByte(path, '/'):], ".")) &&
		namedFolders.MatchString(path) && changes(value)*7 < len(value)
}

func isPathLike(value string) bool {
	return value[0] == '/' || value[0] == '~' || value[0] == '\\' ||
		len(value) >= 3 && isLetter(value[0]) && value[1] == ':' && (value[2] == '\\' || value[2] == '/')
}

// isPlainWord reports letters in ordinary capitalization, optionally joined as
// in "access_token" or "Token-based".
func isPlainWord(word string) bool {
	for part := range strings.FieldsFuncSeq(word, func(r rune) bool { return strings.ContainsRune("-_/.'", r) }) {
		for i := 0; i < len(part); i++ {
			if !isWordByte(part[i]) {
				return false
			}
		}
		if tail := part[1:]; tail != strings.ToLower(tail) && part != strings.ToUpper(part) {
			return false
		}
	}
	return true
}

// LooksRandom reports a token whose characters change more often than in any
// name: a program made it up, so it is secret whatever it is called.
func LooksRandom(value string) bool {
	return isToken(value) && changes(value)*7 >= len(value)
}

// onlyToken reports whether word can be nothing but a token or a part of one:
// it looks random, mixes upper case, lower case, and digits, and is no
// assignment, address, file name, or path.
func onlyToken(word string, minLen int) bool {
	if len(word) < minLen {
		return false
	}
	whole := word
	word = strings.TrimRight(whole, ".,:;!?=")
	size := len(word)
	for size < len(whole) && size < len(word)+2 && whole[size] == '=' {
		size++ // Base64 padding is a part of the token
	}
	digits := countDigits(word)
	mixed := digits > 0 && word != strings.ToLower(word) && word != strings.ToUpper(word)
	// Right below its keyword, more digits than a date has are enough.
	random := LooksRandom(word) || minLen == minBelowLen && digits > 8
	dot := strings.LastIndexByte(word, '.')
	if size < minLen || !mixed || !random || strings.ContainsAny(word, ":=") || dot >= 0 && fileTypes[word[dot+1:]] {
		return false
	}
	folders, named := strings.Split(strings.Trim(word, "/"), "/"), 0
	for _, folder := range folders {
		if len(folder) > 2 && isPlainWord(folder) {
			named++
		}
	}
	// Tokens hold slashes or dots, never both, and hardly ever a word.
	return word[0] != '~' && (len(folders) == 1 || dot < 0) && (len(folders) < 3 || named*2 < len(folders))
}

// changes counts the places at which letters and digits meet, a symbol stands,
// or a capital follows without starting a word, as it does in getUserName.
func changes(word string) int {
	n := 0
	for i := 1; i < len(word); i++ {
		before, c := word[i-1], word[i]
		switch {
		case isDigit(c):
			if isLetter(before) {
				n++
			}
		case isLetter(c):
			startsWord := i+2 < len(word) && isLower(word[i+1]) && isLower(word[i+2])
			if isDigit(before) || isLower(before) && !isLower(c) && !startsWord {
				n++
			}
		case strings.IndexByte(strongSymbols, c) >= 0:
			n++
		}
	}
	return n
}

func countDigits(word string) int {
	n := 0
	for i := range len(word) {
		if isDigit(word[i]) {
			n++
		}
	}
	return n
}

func isLetter(c byte) bool { return c|0x20 >= 'a' && c|0x20 <= 'z' }

// isWordByte also accepts the bytes of accented and non-Latin letters.
func isWordByte(c byte) bool { return isLetter(c) || c >= 0x80 }

func isLower(c byte) bool { return c >= 'a' && c <= 'z' }

func isDigit(c byte) bool { return c >= '0' && c <= '9' }

func isAlnum(c byte) bool { return isLetter(c) || isDigit(c) }
