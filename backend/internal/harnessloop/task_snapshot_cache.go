package harnessloop

import (
	"path/filepath"
	"time"
)

// hashCache remembers the hash of files that did not change since they were read, so that a second snapshot of a
// large folder takes seconds. Only the taking of a snapshot uses it. An undo reads every file.
type hashCache struct {
	Files map[string]cachedHash `json:"files"`
}

type cachedHash struct {
	Size  int64  `json:"s"`
	MTime int64  `json:"m"`
	CTime int64  `json:"c"`
	Read  int64  `json:"r"` // when the bytes were read
	Hash  string `json:"h"`
}

// settledFor is how long a file must have been untouched when it was read. A write in the same clock tick as the
// reading would leave the same times behind.
const settledFor = 2 * time.Second

func (c *hashCache) lookup(rel string, st fileStamp) (string, bool) {
	e, ok := c.Files[foldName(rel)]
	if !ok || st.CTime == 0 || e.Size != st.Size || e.MTime != st.MTime || e.CTime != st.CTime ||
		e.Read-e.CTime < int64(settledFor) || e.Read-e.MTime < int64(settledFor) {
		return "", false
	}
	return e.Hash, true
}

func (t *TaskSnapshots) cachePath(root string) string {
	return filepath.Join(t.folderDir(root), "cache.json")
}

func (t *TaskSnapshots) loadHashCache(root string) *hashCache {
	c := &hashCache{}
	if err := readJSONFile(t.cachePath(root), c); err != nil || c.Files == nil {
		c.Files = map[string]cachedHash{}
	}
	return c
}

// saveHashCache is a matter of speed only: without the file the next snapshot reads everything again.
func (t *TaskSnapshots) saveHashCache(root string, old *hashCache, entries []folderEntry) {
	next := hashCache{Files: make(map[string]cachedHash, len(entries))}
	for _, e := range entries {
		if e.Kind != entryFile || e.Hash == "" || e.stamp.CTime == 0 {
			continue
		}
		key := foldName(e.Path)
		if hash, ok := old.lookup(e.Path, e.stamp); ok && hash == e.Hash {
			next.Files[key] = old.Files[key]
			continue
		}
		next.Files[key] = cachedHash{Size: e.stamp.Size, MTime: e.stamp.MTime, CTime: e.stamp.CTime, Read: e.readAt, Hash: e.Hash}
	}
	_ = writeJSONFile(t.cachePath(root), next)
}
