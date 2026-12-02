'use strict';

const crypto = require('crypto');

const DETAIL_FIELDS = new Set([
  'publisher',
  'series',
  'series_index',
  'issue_number',
  'volume',
  'writer',
  'artist',
  'platform',
  'developer',
  'region'
]);

const FIELD_MAP = Object.freeze([
  ['release_date', 'Release date', 'release_date'],
  ['year', 'Year', 'year'],
  ['genre', 'Genre', 'genre'],
  ['director', 'Director', 'director'],
  ['cast', 'Cast', 'cast'],
  ['rating', 'Rating', 'rating'],
  ['runtime', 'Runtime', 'runtime'],
  ['overview', 'Overview', 'overview'],
  ['external_url', 'External URL', 'tmdb_url'],
  ['image_url', 'Image URL', 'poster_path'],
  ['publisher', 'Publisher', 'type_details.publisher'],
  ['series', 'Series', 'type_details.series'],
  ['issue_number', 'Issue number', 'type_details.issue_number'],
  ['volume', 'Volume', 'type_details.volume'],
  ['writer', 'Writer', 'type_details.writer'],
  ['artist', 'Artist', 'type_details.artist'],
  ['platform', 'Platform', 'type_details.platform'],
  ['developer', 'Developer', 'type_details.developer'],
  ['region', 'Region', 'type_details.region'],
  ['isbn', 'ISBN', 'type_details.isbn']
]);

function valueAt(source, path) {
  return String(path || '').split('.').reduce((value, key) => value?.[key], source);
}

function proposedValue(proposed, field) {
  if (field === 'isbn') return proposed?.identifiers?.isbn ?? null;
  if (DETAIL_FIELDS.has(field)) return proposed?.details?.[field] ?? null;
  return proposed?.[field] ?? null;
}

function isSupplied(value) {
  if (value === null || value === undefined || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function normalizedComparable(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return String(value);
  return String(value).trim();
}

function providerDescriptor(mediaType, config = {}) {
  const type = String(mediaType || '').trim().toLowerCase();
  if (['movie', 'tv_series', 'tv_episode'].includes(type)) return { id: 'tmdb', label: 'TMDB' };
  if (type === 'book') return { id: String(config.booksProvider || 'googlebooks'), label: 'Google Books' };
  if (type === 'audio') return { id: String(config.audioProvider || 'discogs'), label: 'Discogs' };
  if (type === 'game') return { id: String(config.gamesProvider || 'igdb'), label: 'IGDB' };
  if (type === 'comic_book') {
    const provider = String(config.comicsProvider || 'metron').toLowerCase();
    const labels = { comicvine: 'ComicVine', gcd: 'Grand Comics Database', metron: 'Metron' };
    return { id: provider, label: labels[provider] || provider };
  }
  return { id: 'none', label: 'No provider' };
}

function confidenceForLookup(lookupPath, proposed) {
  const path = String(lookupPath || '');
  if (path.includes('identifier_first:')) return 'high';
  if (isSupplied(proposed?.year)) return 'medium';
  return 'review';
}

function providerItemId(item = {}) {
  return item.tmdb_id
    || item.type_details?.provider_issue_id
    || item.type_details?.isbn
    || null;
}

function buildProposalFingerprint(proposed) {
  return crypto.createHash('sha256').update(JSON.stringify(proposed || {})).digest('hex');
}

function buildStagedEnrichmentPreview({ proposed, enrichedItem, result, config = {} }) {
  const provider = providerDescriptor(proposed?.media_type, config);
  const confidence = confidenceForLookup(result?.lookupPath, proposed);
  const suggestions = FIELD_MAP.flatMap(([field, label, sourcePath]) => {
    const currentValue = proposedValue(proposed, field);
    const suggestedValue = valueAt(enrichedItem, sourcePath);
    if (!isSupplied(suggestedValue) || normalizedComparable(currentValue) === normalizedComparable(suggestedValue)) return [];
    return [{
      field,
      label,
      currentValue: isSupplied(currentValue) ? currentValue : null,
      suggestedValue,
      provider: provider.id,
      providerLabel: provider.label,
      confidence,
      lookupPath: result?.lookupPath || 'none',
      sourceUrl: enrichedItem?.tmdb_url || enrichedItem?.type_details?.provider_external_url || null,
      providerItemId: providerItemId(enrichedItem)
    }];
  });
  const lookupStatus = String(result?.lookupStatus || 'none');
  const providerFailed = lookupStatus.split('|').some((entry) => entry.includes(':error:'));
  return {
    status: providerFailed ? 'provider_error' : suggestions.length ? 'suggestions' : (result?.enrichmentStatus || 'no_match'),
    provider,
    confidence,
    lookupPath: result?.lookupPath || 'none',
    lookupStatus,
    providerItemId: providerItemId(enrichedItem),
    sourceUrl: enrichedItem?.tmdb_url || enrichedItem?.type_details?.provider_external_url || null,
    proposalFingerprint: buildProposalFingerprint(proposed),
    suggestions
  };
}

module.exports = {
  buildProposalFingerprint,
  buildStagedEnrichmentPreview,
  confidenceForLookup,
  providerDescriptor,
  proposedValue
};
