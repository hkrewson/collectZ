'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildStagedMatchSnapshot,
  candidateKeys,
  hashSnapshot,
  normalizeIdentifier,
  normalizeTitle
} = require('../services/importStagingReview');

test('staged matching normalization is deterministic', () => {
  assert.equal(normalizeTitle('  The Matrix: Reloaded! '), 'the matrix reloaded');
  assert.equal(normalizeIdentifier('isbn', '978-1-4767-3540-2'), '9781476735402');
  assert.equal(normalizeIdentifier('asin', ' B0 TEST '), 'b0test');
  assert.equal(hashSnapshot({ b: 2, a: 1 }), hashSnapshot({ a: 1, b: 2 }));
});

test('candidate keys include nested editions and owned copies', () => {
  const keys = candidateKeys({ candidates: [{
    candidateKey: 'work:one',
    editions: [{ candidateKey: 'edition:two', ownedCopies: [{ candidateKey: 'copy:three' }] }]
  }] });
  assert.deepEqual([...keys], ['create:new', 'work:one', 'edition:two', 'copy:three']);
});

test('exact edition identifier ranks as high-confidence explainable evidence', async () => {
  const client = {
    calls: 0,
    async query(sql, params) {
      this.calls += 1;
      if (this.calls === 1) {
        assert.match(sql, /m\.space_id = \$7 AND m\.library_id = \$8/);
        assert.deepEqual(params.slice(-2), [10, 20]);
        return { rows: [{
          media_id: 8, public_id: '00000000-0000-4000-8000-000000000008', title: 'Fixture', media_type: 'movie',
          year: 2024, format: 'Blu-ray', upc: null, type_details: {}, media_updated_at: '2026-01-01',
          work_id: '00000000-0000-4000-8000-000000000001', work_updated_at: '2026-01-01'
        }] };
      }
      return { rows: [{
        id: '00000000-0000-4000-8000-000000000002', work_id: '00000000-0000-4000-8000-000000000001',
        edition_name: 'Collector', format_label: 'Blu-ray', release_date: '2024-01-02', source_provider: 'fixture',
        source_item_id: 'edition-2', updated_at: '2026-01-01',
        identifiers: [{ scheme: 'gs1.upc', value: '043396439580' }], copies: []
      }] };
    }
  };
  const snapshot = await buildStagedMatchSnapshot(client, { spaceId: 10, libraryId: 20 }, {
    title: 'Fixture', media_type: 'movie', year: 2024,
    identifiers: { upc: '043396439580' }
  });
  assert.equal(snapshot.suggestedOutcome, 'link');
  assert.equal(snapshot.candidates[0].confidence, 'high');
  assert.equal(snapshot.candidates[0].reasons[0].code, 'identifier_exact');
  assert.equal(snapshot.candidates[0].editions[0].exactIdentifier, true);
  assert.match(snapshot.planHash, /^[0-9a-f]{64}$/);
});
