package license

// SalesOpen says that agnt Pro is on sale. It is the one switch for that: no
// released build may point people to pages that do not exist yet, and a release
// that sells must trust only the new root key (sales_test.go). Turning it on is
// a step of the go-live checklist.
const SalesOpen = false

// SupportAddress is where a message sends people who need a person. It must be
// set before sales open (sales_test.go); while it is empty, no message names
// one.
const SupportAddress = ""
