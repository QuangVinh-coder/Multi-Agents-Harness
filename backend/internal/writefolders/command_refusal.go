package writefolders

import "strings"

// refusalWords are how operating systems and common tools say that a file may not be written, in small letters. The spellings
// without spaces come from PowerShell, Node, and Python and stay the same when the user's Windows is not in English.
var refusalWords = []string{
	"permissiondenied", "unauthorizedaccess", "permissionerror", "eacces", "eperm",
	"is denied", "permission denied", "operation not permitted", "read-only file system",
}

// ReminderAfterCommand returns the sentence that the agent reads after a shell command that was not allowed to write a file,
// and "" after every other command. The sandbox speaks with the words of the operating system: they name the refused file, but
// not the folder in which the worker may write.
//
// It only looks for the words. A command can be refused for another reason, so the sentence says what holds in any case.
func (folders Folders) ReminderAfterCommand(output string) string {
	lowered := strings.ToLower(output)
	for _, word := range refusalWords {
		if strings.Contains(lowered, word) {
			return "AO lets this session create and change files only inside " + folders.Folder +
				". A command that writes anywhere else is refused, also with full access. Do not look for another way to write there."
		}
	}
	return ""
}
