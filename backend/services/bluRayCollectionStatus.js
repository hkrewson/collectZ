'use strict';

const STATUS_RULES = Object.freeze([
  { disposition: 'owned', patterns: ['owned', 'in collection'] },
  { disposition: 'wishlist', patterns: ['wishlist', 'wish list', 'want to buy', 'wanted'] },
  { disposition: 'ordered', patterns: ['ordered', 'preordered', 'pre ordered', 'pre order'] },
  { disposition: 'loaned', patterns: ['loaned', 'on loan'] },
  { disposition: 'for_trade', patterns: ['for trade', 'trade'] },
  { disposition: 'for_sale', patterns: ['want to sell', 'for sale', 'sell'] },
  { disposition: 'rented', patterns: ['rented', 'rental'] },
  { disposition: 'watched', patterns: ['watched', 'seen'] }
]);

const IMPORTABLE_DISPOSITIONS = new Set(['owned', 'wishlist', 'ordered', 'watched']);
const REVIEW_ONLY_DISPOSITIONS = new Set(['loaned', 'for_trade', 'for_sale']);

function normalizeText(value) {
  return String(value ?? '')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function normalizeBluRayCollectionStatus(value) {
  const normalized = normalizeText(value);
  if (!normalized) return 'unknown';
  for (const rule of STATUS_RULES) {
    if (rule.patterns.includes(normalized)) return rule.disposition;
  }
  return 'unknown';
}

function collectionStatusPolicy(value) {
  const disposition = normalizeBluRayCollectionStatus(value);
  if (IMPORTABLE_DISPOSITIONS.has(disposition)) {
    const labels = {
      owned: 'Add or update the Owned Copy for this exact Edition.',
      wishlist: 'Add or update a Wishlist intent for this exact Edition.',
      ordered: 'Add or update an Ordered acquisition intent for this exact Edition.',
      watched: 'Mark this Work watched for the reviewing user without changing ownership.'
    };
    return { disposition, importable: true, reviewOnly: false, automaticSkip: false, outcome: labels[disposition] };
  }
  if (REVIEW_ONLY_DISPOSITIONS.has(disposition)) {
    const labels = {
      loaned: 'Loan details need a reviewer decision before CollectZ can map this state.',
      for_trade: 'Trade intent needs a reviewer decision before CollectZ can map this state.',
      for_sale: 'Sale intent needs a reviewer decision before CollectZ can map this state.'
    };
    return { disposition, importable: false, reviewOnly: true, automaticSkip: false, outcome: labels[disposition] };
  }
  if (disposition === 'rented') {
    return {
      disposition,
      importable: false,
      reviewOnly: false,
      automaticSkip: true,
      outcome: 'Rented titles are retained as source evidence and are not imported.'
    };
  }
  return {
    disposition: 'unknown',
    importable: false,
    reviewOnly: true,
    automaticSkip: false,
    outcome: 'The provider collection status is not recognized and needs review.'
  };
}

module.exports = {
  IMPORTABLE_DISPOSITIONS,
  REVIEW_ONLY_DISPOSITIONS,
  collectionStatusPolicy,
  normalizeBluRayCollectionStatus
};
