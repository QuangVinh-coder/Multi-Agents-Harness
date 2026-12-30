package daemon

import (
	"fmt"
	"strings"

	"github.com/aoagents/agent-orchestrator/backend/internal/harnessloop"
)

// maxNamesInUndoNotice keeps the message to a worker readable: a task can have touched hundreds of files.
const maxNamesInUndoNotice = 20

// writeUndoNotice opens the message to a worker that gets a task again after an undo. The worker remembers its earlier turn;
// without this notice it believes that its work is still in the folder and answers that everything is done.
// WARNING: names only, and always quoted. An AI chose them, and a name with a line break in it could read like a further
// instruction to the worker.
func writeUndoNotice(b *strings.Builder, undone *harnessloop.UndoneAttempt) {
	if undone == nil {
		return
	}
	b.WriteString("NOTE: The Harness took your earlier attempt at this task back. The folder is not as you left it.\n")
	writeNameList(b, "These files, which you had made, were removed:", undone.Removed)
	writeNameList(b, "These files, which you had changed or deleted, were put back as they were before your attempt:", undone.PutBack)
	b.WriteString("Look at the folder as it is now and do the work again. Do not answer that it is already done.\n\n")
}

// writeNameList writes a heading and the file names under it, the first maxNamesInUndoNotice of them and the number of the
// others. Without names it writes nothing.
func writeNameList(b *strings.Builder, title string, names []string) {
	if len(names) == 0 {
		return
	}
	b.WriteString(title + "\n")
	for i, name := range names {
		if i == maxNamesInUndoNotice {
			fmt.Fprintf(b, "- and %d more\n", len(names)-i)
			return
		}
		fmt.Fprintf(b, "- %q\n", name)
	}
}
