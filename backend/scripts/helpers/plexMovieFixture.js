'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { encryptSecret } = require('../../services/crypto');

function createPlexMovieFixture() {
  const token = randomBytes(32).toString('hex');
  const ratingKey = String(randomInt(100000000, 999999999));
  const guid = `plex://movie/${randomUUID()}`;
  const plexMovie = {
    type: 'movie', title: '300', year: 2007, guid, ratingKey, summary: 'Original Plex overview',
    thumb: `/library/metadata/${ratingKey}/thumb`,
    Media: [{ id: ratingKey, Part: [{ id: ratingKey, file: '/fixture/300.mkv', container: 'mkv' }] }]
  };
  const plex = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.searchParams.get('X-Plex-Token') !== token) {
      res.writeHead(401).end();
      return;
    }
    const fixtures = {
      '/library/sections': { Directory: [{ key: '1', title: 'Movies', type: 'movie' }] },
      '/library/sections/1/all': { Metadata: [plexMovie], size: 1, totalSize: 1 }
    };
    const container = fixtures[url.pathname];
    if (!container) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ MediaContainer: container }));
  });

  const connect = async (pool, spaceId) => {
    plex.listen(0, '127.0.0.1');
    await once(plex, 'listening');
    await pool.query(
      `INSERT INTO app_integrations
         (space_id, plex_preset, plex_provider, plex_api_url, plex_api_key_encrypted, plex_library_sections)
       VALUES ($1, 'plex', 'plex', $2, $3, '["1"]'::jsonb)`,
      [spaceId, `http://127.0.0.1:${plex.address().port}`, encryptSecret(token)]
    );
  };
  const sync = async (post, created, updated) => {
    const result = await post('/api/media/import-plex?sync=true', { sectionIds: ['1'] });
    assert.equal(result.summary.errors.length, 0, 'Plex item sync errors');
    assert.equal(result.summary.enrichmentErrors.length, 0, 'Plex ancillary sync errors');
    assert.equal(result.summary.created, created);
    assert.equal(result.summary.updated, updated);
    assert.equal(result.variantsCreated, created);
    assert.equal(result.variantsUpdated, updated);
    return result.createdMediaIds;
  };

  return { movie: plexMovie, connect, sync, close: () => plex.close() };
}

module.exports = { createPlexMovieFixture };
