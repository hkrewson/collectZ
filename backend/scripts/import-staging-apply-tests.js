'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildStagedImportItem,
  findSelectedCandidate,
  needsNativeEdition,
  plannedActionFromKey,
  safeApplyFailure,
  stagedEditionIdentifiers,
  workKind
} = require('../services/importStagingApply');

const snapshot = {
  candidates: [
    {
      candidateKey: 'work:one',
      targetKind: 'work',
      mediaId: 7,
      workId: 'one',
      editions: [{ candidateKey: 'edition:two', id: 'two', ownedCopies: [{ candidateKey: 'copy:three', id: 'three' }] }]
    }
  ]
};

test('selected staged targets retain their native hierarchy', () => {
  assert.deepEqual(findSelectedCandidate(snapshot, 'create:new').plannedAction, 'create');
  assert.deepEqual(findSelectedCandidate(snapshot, 'work:one').plannedAction, 'link_work');
  assert.deepEqual(findSelectedCandidate(snapshot, 'edition:two').editionId, 'two');
  assert.deepEqual(findSelectedCandidate(snapshot, 'copy:three').copyId, 'three');
  assert.equal(findSelectedCandidate(snapshot, 'edition:missing'), null);
});

test('staged proposal builds a bounded canonical import item', () => {
  const item = buildStagedImportItem(
    {
      title: 'Fixture',
      media_type: 'book',
      year: 2024,
      format: 'Hardcover',
      creator: 'Writer',
      edition: 'First',
      identifiers: { isbn: '978-1-23', upc: '', asin: 'B0123' },
      notes: 'Owned'
    },
    { spaceId: 2, libraryId: 3 }
  );
  assert.equal(item.type_details.author, 'Writer');
  assert.equal(item.type_details.edition, 'First');
  assert.equal(item.space_id, 2);
  assert.equal(item.library_id, 3);
  assert.deepEqual(item.owned_formats, ['hardcover']);
});

test('native edition creation requires reviewed product evidence', () => {
  assert.equal(needsNativeEdition({ identifiers: {} }, {}), false);
  assert.equal(needsNativeEdition({ edition: 'Collector', identifiers: {} }, {}), true);
  assert.equal(needsNativeEdition({ identifiers: { upc: '043396439580' } }, {}), true);
  assert.equal(needsNativeEdition({ identifiers: {} }, { editionId: 'edition' }), true);
  assert.deepEqual(stagedEditionIdentifiers({ identifiers: { upc: '0433-9643-9580', asin: ' B0123 ' } }), [
    { scheme: 'gs1.upc', raw: '0433-9643-9580', normalized: '043396439580' },
    { scheme: 'amazon.asin', raw: 'B0123', normalized: 'b0123' }
  ]);
});

test('Apply action and failures stay bounded and user safe', () => {
  assert.equal(plannedActionFromKey('copy:three'), 'link_copy');
  assert.equal(workKind('tv_episode'), 'tv_series');
  assert.deepEqual(safeApplyFailure({ code: 'STALE_TARGET' }), {
    code: 'STALE_TARGET',
    message: 'The selected target changed; refresh matching and review this row again.'
  });
  assert.equal(safeApplyFailure(new Error('database credential detail')).code, 'APPLY_FAILED');
  assert.doesNotMatch(safeApplyFailure(new Error('database credential detail')).message, /credential/i);
});
