// replaySelector names a recorded click by what the user saw: a button or
// link by its role and short visible name, scoped to the nearest landmark
// that makes it unique; a short text with no role (a card's title) by that
// text; a stable CSS name first when there is one. resolveReplaySelector is
// the function the replay driver evaluates to find the element again; these
// cases are its contract.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';

const SCRIPTS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..');

function loadUtils() {
  delete window.__devtool_utils;
  new Function(readFileSync(join(SCRIPTS_DIR, 'utils.js'), 'utf8')).call(window);
  return window.__devtool_utils;
}

const HEADER = '<header><div><nav><ul>' +
  '<li><button>Play</button></li><li><button>Build <svg><path d="M0 0"></path></svg></button>' +
  '<div><a href="/worlds/new"><p>World builder</p><p>Create and edit the worlds your stories happen in</p></a>' +
  '<a href="/characters"><p>Characters</p></a></div></li></ul></nav></header>';

function cards(titles) {
  return titles.map((t) => '<div class="card"><div><h3>' + t + '</h3><p>Updated 3 minutes ago</p></div></div>').join('');
}

describe('replaySelector', () => {
  let utils;
  beforeEach(() => {
    document.body.innerHTML = '';
    utils = loadUtils();
  });

  function named(el) {
    const s = utils.replaySelector(el);
    const r = utils.resolveReplaySelector(s, document);
    if (r === null) {
      expect(document.querySelector(s)).toBe(el);
    } else {
      expect(r).toEqual([el]);
    }
    return s;
  }

  it('names header nav buttons with no ids by role and name within the nav', () => {
    document.body.innerHTML = HEADER + '<main><button>Build</button></main>';
    const [play, build, mainBuild] = document.querySelectorAll('button');
    expect(named(play)).toBe('nav >> role=button[name="Play"]');
    expect(named(build)).toBe('nav >> role=button[name="Build"]');
    expect(named(mainBuild)).toBe('main >> role=button[name="Build"]');
    // A click on the button's icon is a click on the button.
    expect(utils.replaySelector(document.querySelector('path'))).toBe('nav >> role=button[name="Build"]');
  });

  it('names a link by its role and name, or its label text when the name is long', () => {
    document.body.innerHTML = HEADER;
    const chars = document.querySelector('a[href="/characters"] p');
    expect(utils.replaySelector(chars)).toBe('nav >> role=link[name="Characters"]');
    const wb = document.querySelector('a[href="/worlds/new"] p');
    expect(named(wb)).toBe('nav >> text="World builder"');
  });

  it('names a dashboard card by its title, in any order', () => {
    document.body.innerHTML = HEADER + '<main><section>' + cards(['Noir', 'Space', 'Sea']) + '</section></main>';
    const noir = [...document.querySelectorAll('h3')].find((h) => h.textContent === 'Noir');
    const sel = named(noir);
    expect(sel).toBe('main >> text="Noir"');
    // The list reorders and grows on the next load.
    document.body.innerHTML = HEADER + '<main><section>' + cards(['New', 'Sea', 'Noir', 'Space']) + '</section></main>';
    const again = utils.resolveReplaySelector(sel, document);
    expect(again).toHaveLength(1);
    expect(again[0].textContent).toBe('Noir');
    expect(again[0].tagName).toBe('H3');
  });

  it('keeps a stable CSS name when there is one', () => {
    document.body.innerHTML = '<nav><button data-testid="build-nav">Build</button><button aria-label="Close">x</button></nav>';
    const [b, c] = document.querySelectorAll('button');
    expect(utils.replaySelector(b)).toBe('[data-testid="build-nav"]');
    expect(utils.replaySelector(c)).toBe('button[aria-label="Close"]');
  });

  it('scopes by a landmark label, and drops the scope when the page has one landmark-free match', () => {
    document.body.innerHTML = '<nav aria-label="Primary"><button>Home</button></nav><nav aria-label="Footer links"><button>Home</button></nav><div><button>Help</button></div>';
    const [h1, h2, help] = document.querySelectorAll('button');
    expect(named(h1)).toBe('nav[aria-label="Primary"] >> role=button[name="Home"]');
    expect(named(h2)).toBe('nav[aria-label="Footer links"] >> role=button[name="Home"]');
    expect(named(help)).toBe('role=button[name="Help"]');
  });

  it('names a submit button by its name within its form, not by position', () => {
    document.body.innerHTML = '<div><div><form action="/account" method="post"><input type="submit" value="Save"></form></div>' +
      '<div><form name="prefs" method="post"><button>Save</button></form></div>' +
      '<div><form method="post" action="/billing"><button type="submit" aria-label="Save card"><svg><path d="M0 0"></path></svg></button></form></div></div>';
    const [a, b, c] = document.querySelectorAll('input[type="submit"], button');
    expect(named(a)).toBe('form[action="/account"] >> role=button[name="Save"]');
    expect(named(b)).toBe('form[name="prefs"] >> role=button[name="Save"]');
    expect(named(c)).toBe('button[aria-label="Save card"]');
  });

  it('names an icon button by its <svg><title>, else by its title attribute', () => {
    document.body.innerHTML = '<main><div><button><svg><title>Delete</title><path d="M0 0"></path></svg></button></div>' +
      '<div><button title="Archive"><svg><path d="M1 1"></path></svg></button></div>' +
      '<div><button title="Archive"><svg><path d="M2 2"></path></svg></button></div></main>' +
      '<aside><button title="Archive"><svg><path d="M3 3"></path></svg></button></aside>';
    const [del, , , asideArchive] = document.querySelectorAll('button');
    expect(named(del)).toBe('main >> role=button[name="Delete"]');
    expect(named(asideArchive)).toBe('aside >> role=button[name="Archive"]');
    expect(utils.replaySelector(document.querySelectorAll('button')[1])).not.toMatch(/name="Archive"/);
  });

  it('falls back to a path when no name is unique', () => {
    document.body.innerHTML = '<main><div><button>Open</button></div><div><button>Open</button></div></main>';
    const second = document.querySelectorAll('button')[1];
    const s = utils.replaySelector(second);
    expect(s).toMatch(/nth-of-type\(2\)/);
    expect(document.querySelector(s)).toBe(second);
  });

  it('does not name form fields or long text by text', () => {
    document.body.innerHTML = '<main><input name="q"><textarea></textarea><div>' + 'long '.repeat(20) + '</div></main>';
    expect(utils.replaySelector(document.querySelector('input'))).toBe('input[name="q"]');
    expect(utils.replaySelector(document.querySelector('textarea'))).not.toMatch(/text=/);
    expect(utils.replaySelector(document.querySelector('div'))).not.toMatch(/text=/);
  });

  it('escapes quotes and backslashes in a name', () => {
    document.body.innerHTML = '<main><button>Say "hi" \\ now</button><button>Other</button></main>';
    const b = document.querySelector('button');
    expect(named(b)).toBe('main >> role=button[name="Say \\"hi\\" \\\\ now"]');
  });
});

describe('resolveReplaySelector', () => {
  let utils;
  beforeEach(() => {
    document.body.innerHTML = '';
    utils = loadUtils();
  });

  it('is null for CSS, so the caller uses querySelector', () => {
    expect(utils.resolveReplaySelector('#a > b:nth-of-type(2)', document)).toBeNull();
    expect(utils.resolveReplaySelector('button[name="x"]', document)).toBeNull();
  });

  it('matches whitespace-collapsed text exactly, case included', () => {
    document.body.innerHTML = '<nav><a href="/b">  Build\n  now </a><a href="/c">build now</a></nav>';
    const r = utils.resolveReplaySelector('nav >> role=link[name="Build now"]', document);
    expect(r).toHaveLength(1);
    expect(r[0].getAttribute('href')).toBe('/b');
    expect(utils.resolveReplaySelector('nav >> role=link[name="Build"]', document)).toEqual([]);
  });

  it('matches input buttons by value and any role by aria-label', () => {
    document.body.innerHTML = '<form><input type="submit" value="Save"></form><div role="tab" aria-label="Billing">B</div>';
    expect(utils.resolveReplaySelector('role=button[name="Save"]', document)).toHaveLength(1);
    expect(utils.resolveReplaySelector('role=tab[name="Billing"]', document)).toHaveLength(1);
  });

  it('returns the innermost text match only', () => {
    document.body.innerHTML = '<main><div><section><h3>Noir</h3></section></div></main>';
    const r = utils.resolveReplaySelector('main >> text="Noir"', document);
    expect(r.map((e) => e.tagName)).toEqual(['H3']);
  });
});

// A typed field is named, most stable first, by its test id, its name
// attribute, then its label (role and accessible name, resolved by the same
// function replay uses); a React-generated id is never used, and neither is
// an nth-of-type path when a label names the field.
describe('replaySelector for form fields', () => {
  let utils;
  beforeEach(() => {
    document.body.innerHTML = '';
    utils = loadUtils();
  });

  function resolvesTo(sel, el) {
    const r = utils.resolveReplaySelector(sel, document);
    if (r === null) {
      expect(document.querySelector(sel)).toBe(el);
    } else {
      expect(r).toEqual([el]);
    }
  }

  const FORM = '<main><form>' +
    '<div><div><label for=":r1:">Widget name</label><span><input id=":r1:" type="text"></span></div></div>' +
    '<div><div><label for="«r2»">Description</label><textarea id="«r2»"></textarea></div></div>' +
    '<div><label>Color <select id="_r_3_"><option>red</option></select></label></div>' +
    '<div><label for="r4">In stock</label><input id="r4" type="checkbox"></div>' +
    '</form></main>';

  it('names a field with a generated id by its <label for>, not by position', () => {
    document.body.innerHTML = FORM;
    const input = document.querySelector('input[type="text"]');
    const sel = utils.replaySelector(input);
    expect(sel).toBe('main >> role=textbox[name="Widget name"]');
    expect(sel).not.toContain('nth-of-type');
    expect(sel).not.toContain('r1');
    resolvesTo(sel, input);
  });

  it('names a textarea, a wrapped select and a checkbox by their labels', () => {
    document.body.innerHTML = FORM;
    const ta = document.querySelector('textarea');
    const select = document.querySelector('select');
    const box = document.querySelector('input[type="checkbox"]');
    expect(utils.replaySelector(ta)).toBe('main >> role=textbox[name="Description"]');
    expect(utils.replaySelector(select)).toBe('main >> role=combobox[name="Color"]');
    expect(utils.replaySelector(box)).toBe('main >> role=checkbox[name="In stock"]');
    for (const el of [ta, select, box]) resolvesTo(utils.replaySelector(el), el);
  });

  it('prefers a test id, then the name attribute, over the label', () => {
    document.body.innerHTML = '<form><label for=":r9:">Widget name</label><input id=":r9:" name="widgetName" data-testid="widget-name">' +
      '<label for=":ra:">Size</label><input id=":ra:" name="size"></form>';
    const [named, size] = document.querySelectorAll('input');
    expect(utils.replaySelector(named)).toBe('[data-testid="widget-name"]');
    expect(utils.replaySelector(size)).toBe('input[name="size"]');
    resolvesTo(utils.replaySelector(size), size);
  });

  it('scopes a label that repeats to the landmark that makes it unique', () => {
    document.body.innerHTML = '<header><label for=":rb:">Search</label><input id=":rb:" type="search"></header>' +
      '<main><label for=":rc:">Search</label><input id=":rc:"></main>';
    const main = document.querySelector('main input');
    const sel = utils.replaySelector(main);
    expect(sel).toBe('main >> role=textbox[name="Search"]');
    resolvesTo(sel, main);
  });

  it('names a field by aria-labelledby or placeholder when it has no label', () => {
    document.body.innerHTML = '<main><p id="lbl">Quantity</p><input aria-labelledby="lbl" id=":rd:"><input placeholder="Notes" id=":re:"></main>';
    const [qty, notes] = document.querySelectorAll('input');
    expect(utils.replaySelector(qty)).toBe('main >> role=textbox[name="Quantity"]');
    expect(utils.replaySelector(notes)).toBe('main >> role=textbox[name="Notes"]');
    resolvesTo(utils.replaySelector(qty), qty);
  });

  it('falls back to a path for an unlabelled field, never to a generated id', () => {
    document.body.innerHTML = '<main><div><input id=":rf:"></div><div><input id=":rg:"></div></main>';
    const second = document.querySelectorAll('input')[1];
    const sel = utils.replaySelector(second);
    expect(sel).not.toContain(':rg:');
    expect(document.querySelector(sel)).toBe(second);
  });

  it('the resolver tells a field role from a button with the same name', () => {
    document.body.innerHTML = '<form><label for=":rh:">Save</label><input id=":rh:"><button>Save</button></form>';
    expect(utils.resolveReplaySelector('role=textbox[name="Save"]', document)).toEqual([document.querySelector('input')]);
    expect(utils.resolveReplaySelector('role=button[name="Save"]', document)).toEqual([document.querySelector('button')]);
  });
});
