import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placementKey } from '../../packages/core/generators/src/register-extension.ts';

test('a module id that is a valid identifier is written unquoted', () => {
  assert.equal(placementKey('foo'), 'foo');
  assert.equal(placementKey('fooBar2'), 'fooBar2');
});

test('a module id that is not a valid identifier is quoted', () => {
  assert.equal(placementKey('chat-commands'), "'chat-commands'");
  assert.equal(placementKey('2fa'), "'2fa'");
});
