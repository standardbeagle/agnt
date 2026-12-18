package scripts

// DesignLibraryReader returns only the design library reader. The sealed
// renderer supplies its own page adapter in the content frame's isolated world.
func DesignLibraryReader() string { return designLibJS }
