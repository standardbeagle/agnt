// Package crawldrive transports statewalk requests to a project-scoped daemon run.
package crawldrive

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

type DriveClient interface {
	CrawlAttach(protocol.DirectoryFilter, string) error
	CrawlDrive(protocol.DirectoryFilter, string, proto.Request) (proto.Reply, error)
}

// Pipe keeps stdout exclusively for protocol replies, including setup errors.
func Pipe(ctx context.Context, client DriveClient, runID string, in io.Reader, out, logw io.Writer) int {
	dir, attach := os.Getwd()
	filter := protocol.DirectoryFilter{Directory: dir}
	if attach == nil {
		if runID == "" {
			attach = fmt.Errorf("missing --run")
		} else {
			attach = client.CrawlAttach(filter, runID)
		}
	}
	lines := bufio.NewScanner(in)
	lines.Buffer(nil, 4<<20)
	enc := json.NewEncoder(out)
	for lines.Scan() {
		var q proto.Request
		var r proto.Reply
		err := json.Unmarshal(lines.Bytes(), &q)
		switch {
		case attach != nil:
			err = fmt.Errorf("start with agnt crawl run: %w", attach)
		case ctx.Err() != nil:
			err = ctx.Err()
		case err == nil:
			r, err = client.CrawlDrive(filter, runID, q)
		}
		if err != nil {
			r = proto.Fault(err.Error())
		}
		r.ID = q.ID
		if err := enc.Encode(r); err != nil {
			fmt.Fprintln(logw, err)
			return 3
		}
		if q.Op == "bye" || ctx.Err() != nil {
			break
		}
	}
	if err := lines.Err(); err != nil {
		fmt.Fprintln(logw, err)
		return 3
	}
	if attach != nil || ctx.Err() != nil {
		return 3
	}
	return 0
}
