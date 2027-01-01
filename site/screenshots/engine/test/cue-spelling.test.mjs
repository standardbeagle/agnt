// Captions are rewritten back to the script's spelling ("agnt", voiced as
// "agent"). MiniMax sometimes drops the space after a full stop; that must not
// leave the captions saying "agent".
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {joinTagline, restoreCueSpelling} from '../lib/assemble.mjs';
import {spokenText} from '../lib/narration.mjs';

const script = 'agnt wraps your AI tools, and gives them a live view of your browser. This launch page has <#0.3#> a button.';

test('cues get the script spelling back', () => {
  const cues = [{start: 0, end: 2, text: 'agent wraps your AI tools, and gives them'}, {start: 2, end: 4, text: 'a live view of your browser. This launch page has a button.'}];
  const out = restoreCueSpelling(cues, script);
  assert.equal(out[0].text, 'agnt wraps your AI tools, and gives them');
  assert.equal(out[1].text, 'a live view of your browser. This launch page has a button.');
});

test('a full stop run into the next sentence still restores the spelling', () => {
  const cues = [{start: 0, end: 4, text: "agent wraps your AI tools, and gives them a live view of your browser.This launch page has a button."}];
  let warned = '';
  const out = restoreCueSpelling(cues, script, (m) => { warned = m; });
  assert.equal(warned, '');
  assert.equal(out[0].text, 'agnt wraps your AI tools, and gives them a live view of your browser. This launch page has a button.');
});

test('a real word-count mismatch keeps the voice text and reports it', () => {
  const cues = [{start: 0, end: 4, text: 'agent wraps tools'}];
  let warned = '';
  const out = restoreCueSpelling(cues, script, (m) => { warned = m; });
  assert.equal(out, cues);
  assert.match(warned, /3 spoken words vs 20 for the script/);
});

test('lowercase after a dot (a domain) is not split', () => {
  const out = restoreCueSpelling([{start: 0, end: 1, text: 'see github.com now'}], 'see github.com now');
  assert.equal(out[0].text, 'see github.com now');
});

// "ID" is voiced as its letters ("TenantId" → "Tenant I D"), which adds spoken
// words; the captions still read the script's spelling.
test('an ID voiced as letters keeps the script spelling in the captions', () => {
  const line = 'One metadata line filters every table with a TenantId. <#0.2#> His job claims the tenant id, and both customer IDs match.';
  const cues = [
    {start: 0, end: 3, text: 'One metadata line filters every table with a Tenant I D.'},
    {start: 3, end: 6, text: "His job claims the tenant I D, and both customer I D's match."},
  ];
  let warned = '';
  const out = restoreCueSpelling(cues, line, (m) => { warned = m; });
  assert.equal(warned, '');
  assert.deepEqual(out.map((c) => c.text), [
    'One metadata line filters every table with a TenantId.',
    'His job claims the tenant id, and both customer IDs match.',
  ]);
  assert.deepEqual(out.map((c) => [c.start, c.end]), [[0, 3], [3, 6]]);
});

test('a cue boundary inside a voiced ID gives the word to the cue it starts in', () => {
  const cues = [{start: 0, end: 1, text: 'filter by Tenant I'}, {start: 1, end: 2, text: 'D now'}];
  const out = restoreCueSpelling(cues, 'filter by TenantId now');
  assert.deepEqual(out.map((c) => c.text), ['filter by TenantId', 'now']);
});

test('the voice text is what spokenText sends, so a real line round-trips', () => {
  const line = 'His new job even claims Oakridge\'s tenant id. The server overwrites it from his token.';
  const spoken = spokenText(line, 'minimax');
  assert.equal(spoken, "His new job even claims Oakridge's tenant I D. The server overwrites it from his token.");
  const out = restoreCueSpelling([{start: 0, end: 5, text: spoken}], line);
  assert.equal(out[0].text, line);
});

// MiniMax ran "visible. agnt's" together as "visible.agent's": lowercase after
// the stop, since the voice spells agnt "agent". (live-page-queries, n7.)
test('a full stop run into a lowercase word still restores the spelling', () => {
  const line = "Inspected, the message is styled to be visible. agnt's layout check says why.";
  const cues = [{start: 0, end: 2, text: 'Inspected, the message is styled to be'}, {start: 2, end: 4, text: "visible.agent's layout check says why."}];
  let warned = '';
  const out = restoreCueSpelling(cues, line, (m) => { warned = m; });
  assert.equal(warned, '');
  assert.deepEqual(out.map((c) => c.text), ['Inspected, the message is styled to be', "visible. agnt's layout check says why."]);
});

// A word that starts with a dot ends no sentence. The capital split counted .NET
// as two and the loose one .mcp.json, so no count agreed and the line kept the
// voice's text, dropped space included. (coding-assistant, n4.)
test('.NET beside .mcp.json: a dropped space in the line is still restored', () => {
  const line = "BifrostQL is a .NET library. The project's .mcp.json has one address. That server speaks MCP.";
  let warned = '';
  const out = restoreCueSpelling([{start: 0, end: 4, text: line.replace('. That', '.That')}], line, (m) => { warned = m; });
  assert.equal(warned, '');
  assert.equal(out[0].text, line);
});

test('a domain stays one word when the counts already agree', () => {
  const out = restoreCueSpelling([{start: 0, end: 1, text: 'agent runs at github.com now'}], 'agnt runs at github.com now');
  assert.equal(out[0].text, 'agnt runs at github.com now');
});

test('a one-word tagline ending is burned before the cut, not under the card', () => {
  const cue = (start, end, text) => ({start, end, text});
  const cues = [cue(0, 2, 'It works.'), cue(8, 9.6, 'agnt. Give your AI'), cue(10.05, 10.6, 'eyes.')];
  assert.deepEqual(joinTagline(cues, [[10, 13]]).map((c) => c.text), ['It works.', 'agnt. Give your AI eyes.']);
  assert.equal(cues[1].text, 'agnt. Give your AI', 'the sidecar cues are untouched');
  // A line said on the card, or a word with no cut before it, stays its own caption.
  assert.equal(joinTagline([cues[1], cue(10.05, 12, 'eyes on the page.')], [[10, 13]]).length, 2);
  assert.equal(joinTagline(cues, []).length, 3);
});

test('the dots inside an abbreviation end no sentence', () => {
  // "I.D." is one word to the voice; "API.The" is two that lost their space.
  const line = 'It serves your schema as an API. The foreign key needs no order I.D., so it saves.';
  let warned = null;
  const out = restoreCueSpelling([{start: 0, end: 5, text: line.replace('. The', '.The')}], line, (m) => { warned = m; });
  assert.equal(warned, null);
  assert.equal(out[0].text, line);
});

test('an abbreviation stays one word beside a full stop run into a lowercase word', () => {
  const line = 'The order I.D. is visible. agnt\'s overlay shows it.';
  let warned = null;
  const out = restoreCueSpelling([{start: 0, end: 5, text: "The order I.D. is visible.agent's overlay shows it."}], line, (m) => { warned = m; });
  assert.equal(warned, null);
  assert.equal(out[0].text, line);
});
