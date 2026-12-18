package daemon

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/chromedp/cdproto/accessibility"
	"github.com/chromedp/cdproto/cdp"
	"github.com/chromedp/cdproto/dom"
	"github.com/chromedp/cdproto/runtime"
	chrome "github.com/chromedp/chromedp"
	"github.com/chromedp/chromedp/kb"
	"github.com/standardbeagle/agnt/internal/crawlmodel"
)

var (
	errControlMissing   = errors.New("control missing")
	errControlAmbiguous = errors.New("control ambiguous")
	errControlDisabled  = errors.New("control disabled")
	interactiveRoles    = []string{"button", "link", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "checkbox", "radio", "switch", "option", "combobox", "textbox", "searchbox"}
)

func (b *crawlBrowser) Step(ctx context.Context, scope string, s crawlmodel.Step) error {
	switch {
	case s.Navigate != nil:
		return b.Navigate(ctx, *s.Navigate)
	case s.WaitIdle != nil:
		return b.WaitQuiet(ctx, 30*time.Second)
	case s.Press != nil:
		key := *s.Press
		if v, ok := map[string]string{"Enter": kb.Enter, "Tab": kb.Tab, "Escape": kb.Escape, "Space": " ", "Backspace": kb.Backspace, "Delete": kb.Delete, "ArrowLeft": kb.ArrowLeft, "ArrowRight": kb.ArrowRight, "ArrowDown": kb.ArrowDown, "ArrowUp": kb.ArrowUp, "Home": kb.Home, "End": kb.End}[key]; ok {
			key = v
		} else if len([]rune(key)) != 1 {
			return fmt.Errorf("unknown key %q", key)
		}
		return b.run(ctx, 10*time.Second, chrome.KeyEvent(key))
	}
	var name string
	for _, ptr := range []*string{s.Control, s.Fill, s.Select, s.Check, s.Uncheck} {
		if ptr != nil {
			name = *ptr
		}
	}
	disabled := false
	err := b.run(ctx, 10*time.Second, chrome.ActionFunc(func(ctx context.Context) error {
		for {
			id, axDisabled, err := crawlFind(ctx, scope, name, s)
			if err != nil {
				return err
			}
			var state struct{ Disabled, Editable, Checked bool }
			err = crawlNode(ctx, id, `function(){return {disabled:this.matches(":disabled,[disabled],[aria-disabled=true]"),editable:!this.readOnly&&(this.isContentEditable||this.matches("input,textarea,select")),checked:this.checked||this.getAttribute("aria-checked")==="true"}}`, &state)
			if err != nil {
				return err
			}
			disabled = axDisabled || state.Disabled
			if !disabled && (s.Fill == nil && s.Select == nil || state.Editable) {
				return crawlInteract(ctx, id, s, state.Checked)
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(100 * time.Millisecond):
			}
		}
	}))
	if errors.Is(err, context.DeadlineExceeded) && disabled && s.Control != nil {
		return fmt.Errorf("%w: %q", errControlDisabled, name)
	}
	if err != nil {
		return fmt.Errorf("target %q: %w", name, err)
	}
	return nil
}

func crawlFind(ctx context.Context, scope, name string, s crawlmodel.Step) (cdp.BackendNodeID, bool, error) {
	root, err := dom.GetDocument().Do(ctx)
	if err != nil {
		return 0, false, err
	}
	if scope != "" {
		ids, err := dom.QuerySelectorAll(root.NodeID, scope).Do(ctx)
		if err != nil {
			return 0, false, err
		}
		if len(ids) != 1 {
			return 0, false, fmt.Errorf("scope %q matched %d elements", scope, len(ids))
		}
		root, err = dom.DescribeNode().WithNodeID(ids[0]).Do(ctx)
		if err != nil {
			return 0, false, err
		}
	}
	if s.Control == nil {
		ids, e := dom.QuerySelectorAll(root.NodeID, name).Do(ctx)
		if e == nil && len(ids) > 1 {
			return 0, false, fmt.Errorf("field %q matched %d elements", name, len(ids))
		}
		if e == nil && len(ids) == 1 {
			n, e := dom.DescribeNode().WithNodeID(ids[0]).Do(ctx)
			if e != nil {
				return 0, false, e
			}
			return n.BackendNodeID, false, nil
		}
	}
	query := accessibility.QueryAXTree().WithBackendNodeID(root.BackendNodeID).WithAccessibleName(name)
	if s.Role != nil {
		query = query.WithRole(*s.Role)
	}
	nodes, err := query.Do(ctx)
	if err != nil {
		return 0, false, err
	}
	roles := interactiveRoles
	switch {
	case s.Fill != nil:
		roles = []string{"textbox", "searchbox", "combobox"}
	case s.Select != nil:
		roles = []string{"combobox", "listbox"}
	case s.Check != nil || s.Uncheck != nil:
		roles = []string{"checkbox", "radio", "switch"}
	}
	var matches []*accessibility.Node
	for _, n := range nodes {
		if !n.Ignored && n.Role != nil && slices.Contains(roles, strings.Trim(string(n.Role.Value), `"`)) {
			matches = append(matches, n)
		}
	}
	if len(matches) != 1 {
		cause := errControlAmbiguous
		if len(matches) == 0 {
			cause = errControlMissing
		}
		if s.Control == nil {
			cause = errors.New("field lookup failed")
		}
		return 0, false, fmt.Errorf("%w: %q matched %d elements", cause, name, len(matches))
	}
	n := matches[0]
	for _, p := range n.Properties {
		if p.Name == "disabled" && p.Value != nil && string(p.Value.Value) == "true" {
			return n.BackendDOMNodeID, true, nil
		}
	}
	return n.BackendDOMNodeID, false, nil
}

func crawlNode(ctx context.Context, id cdp.BackendNodeID, fn string, out any) error {
	obj, err := dom.ResolveNode().WithBackendNodeID(id).Do(ctx)
	if err != nil {
		return err
	}
	defer runtime.ReleaseObject(obj.ObjectID).Do(ctx)
	v, ex, err := runtime.CallFunctionOn(fn).WithObjectID(obj.ObjectID).WithReturnByValue(true).Do(ctx)
	if err != nil {
		return err
	}
	if ex != nil {
		return ex
	}
	if out != nil {
		return json.Unmarshal(v.Value, out)
	}
	return nil
}

func crawlInteract(ctx context.Context, id cdp.BackendNodeID, s crawlmodel.Step, checked bool) error {
	if s.Check != nil && checked || s.Uncheck != nil && !checked {
		return nil
	}
	if err := dom.ScrollIntoViewIfNeeded().WithBackendNodeID(id).Do(ctx); err != nil {
		return err
	}
	if s.Fill != nil {
		if err := dom.Focus().WithBackendNodeID(id).Do(ctx); err != nil {
			return err
		}
		if err := crawlNode(ctx, id, `function(){if(this.select)this.select();else window.getSelection().selectAllChildren(this)}`, nil); err != nil {
			return err
		}
		return chrome.KeyEvent(kb.Backspace + *s.Value).Do(ctx)
	}
	if s.Select != nil {
		return crawlNode(ctx, id, `function(){const val=`+crawlJS(*s.Option)+`;
 const o=Array.from(this.options).find(x=>x.value===val||x.label===val);
 if(!o||o.disabled)throw Error("option unavailable");
 this.value=o.value;for(const type of ["input","change"])this.dispatchEvent(new Event(type,{bubbles:true}))}`, nil)
	}
	box, err := dom.GetBoxModel().WithBackendNodeID(id).Do(ctx)
	if err != nil {
		return err
	}
	q := box.Border
	return chrome.MouseClickXY((q[0]+q[4])/2, (q[1]+q[5])/2).Do(ctx)
}
