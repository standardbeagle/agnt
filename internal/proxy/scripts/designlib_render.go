package scripts

// DesignLibraryReader returns only the design library reader. The sealed
// renderer supplies its own page adapter in the content frame's isolated world.
// module-parts comes with it, because the reader is made of parts.
func DesignLibraryReader() string { return modulePartsJS + "\n" + designLibJS }

// SourceMap returns the source map reader Inspect shares with the states
// crawl, which evaluates it in the content frame's isolated world.
func SourceMap() string { return sourceMapJS }
