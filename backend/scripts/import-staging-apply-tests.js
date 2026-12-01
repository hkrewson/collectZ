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

test('staged proposal carries reviewed rich fields into canonical and native targets', () => {
  const item = buildStagedImportItem(
    {
      title: 'Fixture', original_title: 'Original Fixture', media_type: 'movie', release_date: '2024-03-15',
      year: 2024, format: 'Blu-ray', owned_formats: ['Blu-ray', 'Digital'], creator: 'Fallback Director',
      director: 'Reviewed Director', genre: 'Drama', cast: 'Actor One', rating: 7.5, user_rating: 9,
      overview: 'Reviewed overview', runtime: 123, external_url: 'https://example.test/title',
      image_url: 'https://example.test/poster.jpg', edition: 'Collector', details: { region: 'US', platform: '4K UHD' },
      location: 'Shelf A', signed_by: 'Signer', signed_role: 'Director', signed_on: '2024-04-05', signed_at: 'Convention',
      identifiers: { upc: '0043396507234' }
    },
    { spaceId: 2, libraryId: 3 }
  );
  assert.equal(item.original_title, 'Original Fixture');
  assert.equal(item.release_date, '2024-03-15');
  assert.deepEqual(item.owned_formats, ['blu-ray', 'digital']);
  assert.equal(item.director, 'Reviewed Director');
  assert.equal(item.user_rating, 9);
  assert.equal(item.poster_path, 'https://example.test/poster.jpg');
  assert.equal(item.type_details.region, 'US');
  assert.equal(item.location, 'Shelf A');
  assert.equal(item.signed_on, '2024-04-05');
  assert.equal(needsNativeEdition({ format: 'Blu-ray', identifiers: {} }, {}), true);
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
