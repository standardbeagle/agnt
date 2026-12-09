// "ID" is read aloud as its letters, never as the word "id" (MiniMax said
// "TenantId" and "tenant id" as "tenant-id"). The voice gets "I D"; see
// speakIds in lib/narration.mjs for why that form.
import './tmp.mjs';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {speakIds, spokenText} from '../lib/narration.mjs';

test('id, ID and Id are spoken as letters, punctuation kept', () => {
  for (const [w, said] of [['id', 'I D'], ['ID', 'I D'], ['Id', 'I D'], ['id.', 'I D.'], ['(ID),', '(I D),'], ['"id"', '"I D"']]) {
    assert.equal(speakIds(w), said, w);
  }
});

test('plurals and possessives are spoken "I D\'s"', () => {
  for (const w of ['ids', 'IDs', 'Ids', "ID's", 'id’s']) assert.equal(speakIds(w), "I D's", w);
});

test('an Id or ID closing a camelCase or PascalCase part is split off', () => {
  for (const [w, said] of [
    ['CustomerId', 'Customer I D'], ['TenantId,', 'Tenant I D,'], ['tenantID', 'tenant I D'],
    ['customerIds', "customer I D's"], ['TenantIDs.', "Tenant I D's."], ['TenantIdColumn', 'Tenant I D Column'],
    ['user2Id', 'user2 I D'], ['OpenID', 'Open I D'],
  ]) assert.equal(speakIds(w), said, w);
});

test('snake_case and kebab-case names with an id part are read with spaces', () => {
  for (const [w, said] of [['tenant_id', 'tenant I D'], ['customer_ids', "customer I D's"], ['id-token', 'I D token'], ['Tenant-ID', 'Tenant I D'], ['tenantId_x', 'tenant I D x']]) {
    assert.equal(speakIds(w), said, w);
  }
});

test('words that only contain the letters are left alone', () => {
  for (const w of ['idea', 'Idea', 'idle', 'valid', 'Idaho', 'UUID', 'GUID', 'Identity', 'UserIdentity', 'did', 'squid', 'I.D.', "I'd", 'IDE', 'myIDE', 'paid', 'user_name', 'e-mail', 'Ideas']) {
    assert.equal(speakIds(w), w, w);
  }
});

test('code-ish tokens are left alone', () => {
  for (const w of ['id=3', '?id=3', 'user.id', '/users/:id', 'row[id]', 'id()', '{id}', 'a@id', '`id`', '<#0.3#>']) {
    assert.equal(speakIds(w), w, w);
  }
});

test('spokenText reads ID as letters for both providers and keeps pauses', () => {
  const line = 'agnt filters every TenantId. <#0.25#> The tenant id is idle.';
  assert.equal(spokenText(line, 'minimax'), 'agent filters every Tenant I D. <#0.25#> The tenant I D is idle.');
  assert.equal(spokenText(line, 'edge'), 'agent filters every Tenant I D. The tenant I D is idle.');
  assert.equal(spokenText('a pause after the id<#0.3#>then on', 'minimax'), 'a pause after the I D<#0.3#>then on');
});

test('a line with no ID is sent unchanged (its voice cache stays valid)', () => {
  const line = 'Ben tries to cancel Oakridge\'s job one. <#0.2#> A valid idea, idle on 2 = 3.';
  assert.equal(spokenText(line, 'minimax'), line);
});
