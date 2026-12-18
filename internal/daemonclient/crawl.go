package daemonclient

import (
	"encoding/json"

	"github.com/standardbeagle/agnt/internal/protocol"
	"github.com/standardbeagle/agnt/internal/statewalk/proto"
)

func (c *Client) crawlRun(action string, f protocol.DirectoryFilter, id string, q any) ([]byte, error) {
	p := outboxScope(f)
	p["run_id"] = id
	if q != nil {
		p["request"] = q
	}
	conn := c.crawlConnection(action, f)
	if conn != c.conn {
		defer conn.Close()
	}
	return conn.Request(protocol.VerbCrawl, action).WithJSON(p).Bytes()
}

func (c *Client) CrawlStart(f protocol.DirectoryFilter, proxy string, seed uint64, idleSeconds int) (map[string]any, error) {
	p := outboxScope(f)
	p["proxy_id"], p["seed"], p["idle_seconds"] = proxy, seed, idleSeconds
	conn := c.crawlConnection("START", f)
	if conn != c.conn {
		defer conn.Close()
	}
	return conn.Request(protocol.VerbCrawl, "START").WithJSON(p).JSON()
}

func (c *Client) CrawlAttach(f protocol.DirectoryFilter, id string) error {
	_, err := c.crawlRun("ATTACH", f, id, nil)
	return err
}

func (c *Client) CrawlDrive(f protocol.DirectoryFilter, id string, q proto.Request) (r proto.Reply, err error) {
	raw, err := c.crawlRun("DRIVE", f, id, q)
	if err == nil {
		err = json.Unmarshal(raw, &r)
	}
	return
}

func (c *Client) crawlStatus(action string, f protocol.DirectoryFilter, id string) (r map[string]any, err error) {
	raw, err := c.crawlRun(action, f, id, nil)
	if err == nil {
		err = json.Unmarshal(raw, &r)
	}
	return
}

func (c *Client) CrawlEnd(f protocol.DirectoryFilter, id string) (map[string]any, error) {
	return c.crawlStatus("END", f, id)
}

func (c *Client) CrawlStatus(f protocol.DirectoryFilter, id string) (map[string]any, error) {
	return c.crawlStatus("STATUS", f, id)
}

func (rc *ResilientClient) CrawlStart(f protocol.DirectoryFilter, proxy string, seed uint64, idleSeconds int) (map[string]any, error) {
	return withResult(rc, func(c *Client) (map[string]any, error) { return c.CrawlStart(f, proxy, seed, idleSeconds) })
}

func (rc *ResilientClient) CrawlAttach(f protocol.DirectoryFilter, id string) error {
	_, err := withResult(rc, func(c *Client) (bool, error) { return true, c.CrawlAttach(f, id) })
	return err
}

func (rc *ResilientClient) CrawlDrive(f protocol.DirectoryFilter, id string, q proto.Request) (proto.Reply, error) {
	return withResult(rc, func(c *Client) (proto.Reply, error) { return c.CrawlDrive(f, id, q) })
}

func (rc *ResilientClient) CrawlEnd(f protocol.DirectoryFilter, id string) (map[string]any, error) {
	return withResult(rc, func(c *Client) (map[string]any, error) { return c.CrawlEnd(f, id) })
}

func (rc *ResilientClient) CrawlStatus(f protocol.DirectoryFilter, id string) (map[string]any, error) {
	return withResult(rc, func(c *Client) (map[string]any, error) { return c.CrawlStatus(f, id) })
}
