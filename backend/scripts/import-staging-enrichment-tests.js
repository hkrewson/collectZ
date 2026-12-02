'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { buildStagedEnrichmentPreview, providerDescriptor } = require('../services/importStagingEnrichment');

function proposal(overrides = {}) {
  return {
    title: 'Example',
    media_type: 'movie',
    year: 2024,
    identifiers: { isbn: null, upc: '012345678905', asin: null },
    details: {},
    ...overrides
  };
}

test('staged enrichment preview emits field-level provider suggestions without replacing the proposal', () => {
  const proposed = proposal();
  const preview = buildStagedEnrichmentPreview({
    proposed,
    enrichedItem: {
      title: 'Example',
      year: 2024,
      director: 'Example Director',
      overview: 'Provider overview',
      poster_path: 'https://image.example/poster.jpg',
      tmdb_id: 42,
      tmdb_url: 'https://www.themoviedb.org/movie/42',
      type_details: {}
    },
    result: { enrichmentStatus: 'enriched', lookupPath: 'identifier_first:ean_upc|title_fallback', lookupStatus: 'tmdb:hit' }
  });
  assert.equal(preview.status, 'suggestions');
  assert.equal(preview.provider.label, 'TMDB');
  assert.equal(preview.confidence, 'high');
  assert.deepEqual(preview.suggestions.map((entry) => entry.field), ['director', 'overview', 'external_url', 'image_url']);
  assert.equal(proposed.director, undefined);
  assert.equal(preview.providerItemId, 42);
});

test('staged enrichment preview does not suggest values already present', () => {
  const proposed = proposal({ director: 'Keep Me', overview: 'Already supplied' });
  const preview = buildStagedEnrichmentPreview({
    proposed,
    enrichedItem: { director: 'Keep Me', overview: 'Already supplied', type_details: {} },
    result: { enrichmentStatus: 'enriched', lookupPath: 'title_fallback', lookupStatus: 'tmdb:hit' }
  });
  assert.deepEqual(preview.suggestions, []);
});

test('staged enrichment preview reports provider failures honestly', () => {
  const preview = buildStagedEnrichmentPreview({
    proposed: proposal({ media_type: 'game' }),
    enrichedItem: { type_details: {} },
    result: { enrichmentStatus: 'no_match', lookupPath: 'title_fallback', lookupStatus: 'igdb:title:error:429' },
    config: { gamesProvider: 'igdb' }
  });
  assert.equal(preview.status, 'provider_error');
  assert.equal(preview.provider.label, 'IGDB');
  assert.deepEqual(preview.suggestions, []);
});

test('provider descriptors follow configured media-specific providers', () => {
  assert.deepEqual(providerDescriptor('book', {}), { id: 'googlebooks', label: 'Google Books' });
  assert.deepEqual(providerDescriptor('comic_book', { comicsProvider: 'comicvine' }), { id: 'comicvine', label: 'ComicVine' });
});
