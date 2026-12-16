'use strict';

const STORED_CREDENTIAL_MASK = '••••••••';

function hasCredentialInput(value) {
  return typeof value === 'string' && value.trim() !== '' && value.trim() !== STORED_CREDENTIAL_MASK;
}

function credentialWriteIntent(value, clear = false) {
  if (clear === true) return 'clear';
  return hasCredentialInput(value) ? 'replace' : 'keep';
}

function resolveStoredCredential({ value, clear, stored, encrypt = (input) => input }) {
  const intent = credentialWriteIntent(value, clear);
  if (intent === 'clear') return null;
  if (intent === 'replace') return encrypt(value);
  return stored ?? null;
}

module.exports = { STORED_CREDENTIAL_MASK, hasCredentialInput, credentialWriteIntent, resolveStoredCredential };
