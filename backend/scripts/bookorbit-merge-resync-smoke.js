#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const { randomBytes, randomInt, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { createServer } = require('node:http');
const bcrypt = require('bcrypt');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { setCanonicalFieldControl } = require('../services/canonicalMediaFieldControls');
const { HttpClient } = require('./edition-readback-http-smoke');
const { createScopedSmokeUser } = require('./helpers/scopedSmokeUser');
const { seedReviewedEdition } = require('./work-consolidation-smoke');

async function main({ libraryConsolidation = false } = {}) {
  const suffix = randomUUID();
  const email = `bookorbit-merge-${suffix}@example.invalid`;
  const password = `Smoke-${randomBytes(24).toString('hex')}`;
  const credentials = {
    username: `fixture-${suffix}`,
    password: randomBytes(32).toString('hex'),
    apiKey: randomBytes(32).toString('hex')
  };
  const bookId = randomInt(100000000, 999999999);
  const externalId = `urn:bookorbit:book:${bookId}`;
  const expectedIds = { comicvine: '315507', goodreads: '123777928' };
  const metadataSource = { provider: 'comicvine', providerItemId: expectedIds.comicvine };
  const title = 'Groo: Death and Taxes #3';
  let observedYear = 2002;
  const nativeYears = [];
  const server = createServer((req, res) => {
    if (req.url === '/api/v1/opds' && req.headers.authorization ===
      `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`) {
      res.writeHead(200, { 'content-type': 'application/atom+xml' }).end(
        `<feed xmlns="http://www.w3.org/2005/Atom">
          <id>urn:bookorbit:merge-smoke</id><title>BookOrbit merge fixture</title>
          <entry><id>${externalId}</id><title>${title}</title>
          <updated>2026-12-12T12:00:00Z</updated>
          <link rel="http://opds-spec.org/acquisition" type="application/vnd.comicbook+zip" href="/download/${bookId}.cbz"/>
          </entry></feed>`
      );
      return;
    }
    if (req.url === `/api/v1/books/${bookId}` && req.headers['x-api-key'] === credentials.apiKey) {
      nativeYears.push(observedYear);
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        id: bookId, providerIds: expectedIds, metadataSource,
        originalPublishedYear: 2002, publishedYear: observedYear, linkGroupId: bookId + 1,
        linkIsLead: true,
        linkSelf: {
          bookId, title, libraryName: 'Comics', formats: ['cbz'], mediaKind: 'comic',
          status: 'available', isLead: true, editionName: 'Direct Market Edition',
          publishedYear: observedYear, originalPublishedYear: 2002
        },
        linkedBooks: [{
          bookId: bookId + 2, title, libraryName: 'Comics', formats: ['cbz'],
          mediaKind: 'comic', status: 'available', editionName: 'Newsstand Edition'
        }],
        ...(libraryConsolidation && { seriesId: String(bookId + 3), seriesName: 'Groo: Death and Taxes', seriesIndex: '3' }),
        comicMetadata: { issueNumber: '3' },
        updatedAt: `${observedYear}-12-12T12:00:00Z`
      }));
      return;
    }
    res.writeHead(404).end();
  });

  const http = new HttpClient();
  const post = (path, body, expected = 200) => http.request(path, { method: 'POST', csrf: true, expected, body });
  const get = (path, expected = 200) => http.request(path, { expected });
  let actorId;
  let connectionPath;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    actorId = await createScopedSmokeUser({ pool, email, password, name: 'BookOrbit merge smoke', role: 'admin' });
    const { rows: [fixtureScope] } = await pool.query(
      `SELECT l.space_id, l.id AS library_id
         FROM users u
         JOIN libraries l ON l.id = u.active_library_id
        WHERE u.id = $1`,
      [actorId]
    );
    assert.ok(fixtureScope?.space_id && fixtureScope.library_id, 'BookOrbit smoke fixture scope was not created');
    const { space_id: spaceId, library_id: libraryId } = fixtureScope;

    await post('/api/auth/login', { email, password });
    await post('/api/auth/reauthenticate', { password });
    const { active_library_id: activeLibraryId } = await get('/api/auth/scope');
    assert.equal(activeLibraryId, libraryId, 'BookOrbit smoke session must use the fixture library');
    const connectionsPath = `/api/spaces/${spaceId}/integrations/bookorbit-connections`;
    const { connection } = await post(connectionsPath, {
      name: 'BookOrbit merge fixture',
      baseUrl: `http://127.0.0.1:${server.address().port}`,
      settings: { catalogPath: '/api/v1/opds', timeoutMs: 5000, maxPages: 5 },
      credentials
    }, 201);
    connectionPath = `${connectionsPath}/${connection.id}`;

    const sync = async (created, updated) => {
      const result = await post('/api/media/import-bookorbit?sync=true', { connectionId: connection.id });
      assert.equal(result.summary.errors.length, 0, 'BookOrbit import errors');
      assert.equal(result.summary.created, created);
      assert.equal(result.summary.updated, updated);
      assert.equal(result.summary.nativeMetadata.providerIdentifierRows, 1);
      assert.equal(result.summary.nativeMetadata.metadataSourceRows, 1);
      if (updated) assert.equal(result.auditRows[0]?.matched_by, 'external_identity');
    };
    const withScope = (work) => withAuthorizedScopeTransaction(pool, { spaceId, libraryId }, actorId, work);
    const providerControl = async (id) => withScope(async (db) => (await db.query(
      `SELECT authority, provider_write_mode, locked, last_observed_at
         FROM canonical_media_field_controls
        WHERE media_id=$1 AND source_provider_connection_id=$2
          AND field_path='type_details.bookorbit_comicvine_id'`,
      [id, connection.id]
    )).rows[0]);
    const readState = () => withScope(async (db) => ({
      media: (await db.query(
        `SELECT id, public_id, import_source, COALESCE(type_details, '{}'::jsonb) AS type_details
           FROM media WHERE library_id=$1 ORDER BY id`,
        [libraryId]
      )).rows,
      identity: (await db.query(
        'SELECT id, media_id, external_id_normalized FROM external_media_identities WHERE space_id=$1 AND provider_connection_id=$2 AND active',
        [spaceId, connection.id]
      )).rows,
      memberships: (await db.query(
        'SELECT id, media_id, provider_series_record_id FROM media_series_memberships WHERE space_id=$1 AND provider_connection_id=$2 ORDER BY id',
        [spaceId, connection.id]
      )).rows
    }));
    const observationsFor = async (id) => (await get(`/api/media/${id}/provider-observations?limit=20`)).observations;

    await sync(1, 0);
    const initial = await readState();
    assert.equal(initial.media.length, 1);
    const [imported] = initial.media;
    const [identity] = initial.identity;
    assert.deepEqual(initial.identity, [{ id: identity.id, media_id: imported.id, external_id_normalized: externalId }]);
    const originalControl = await providerControl(imported.id);
    assert.equal(originalControl.authority, 'provider');
    const [originalObservation] = await observationsFor(imported.id);
    const immutableFacts = ({ id, fingerprint, observedMediaPublicId, facts }) => ({
      id, fingerprint, observedMediaPublicId, facts
    });
    assert.equal(originalObservation.observedMediaPublicId, imported.public_id);
    assert.deepEqual(originalObservation.facts.metadataSource, metadataSource);
    assert.equal(originalObservation.facts.editionGroup?.providerGroupId, bookId + 1);

    const survivor = await post('/api/media', { title, media_type: 'comic_book' }, 201);
    const originalSurvivor = (await readState()).media.find(({ id }) => id === survivor.id);
    assert.notEqual(originalSurvivor.import_source, 'bookorbit');
    const merge = { canonical_id: survivor.id, duplicate_id: imported.id };
    const endpoint = `/api/media/${survivor.id}/consolidation`;
    if (libraryConsolidation) {
      const { plan } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.equal(plan.edition_count, 0);
      assert.equal(plan.owned_copy_count, 0);
      assert.deepEqual(plan.blockers, []);
      await withScope((db) => db.query("UPDATE media SET type_details = '{\"issue_number\":\"4\"}' WHERE id=$1", [survivor.id]));
      const { plan: conflict } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.match(conflict.blockers[0], /issue.*conflict/i);
      await post(`${endpoint}/apply`, { compared_id: imported.id, fingerprint: conflict.fingerprint }, 409);
      await withScope((db) => db.query("UPDATE media SET type_details = '{}' WHERE id=$1", [survivor.id]));
      await withScope(async (db) => {
        await db.query('UPDATE media SET tmdb_id=$1 WHERE id=ANY($2::int[])', [bookId, [imported.id, survivor.id]]);
        await db.query("UPDATE media SET title='Another comic #3' WHERE id=$1", [survivor.id]);
      });
      const { plan: differentTitle } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.ok(differentTitle.blockers.some((message) => message.includes('matching titles')));
      await post(`${endpoint}/apply`, { compared_id: imported.id, fingerprint: differentTitle.fingerprint }, 409);
      await withScope(async (db) => {
        await db.query('UPDATE media SET tmdb_id = NULL WHERE id=ANY($1::int[])', [[imported.id, survivor.id]]);
        await db.query('UPDATE media SET title=$2 WHERE id=$1', [survivor.id, title]);
      });
    }
    const scope = { spaceId, libraryId };
    const editions = libraryConsolidation ? await withScope(async (db) => [
      await seedReviewedEdition(db, scope, actorId, survivor.id, { workKind: 'comic_book', label: 'Newsstand', format: 'physical', provider: 'manual' }),
      await seedReviewedEdition(db, scope, actorId, imported.id, { workKind: 'comic_book', label: 'Direct Market', format: 'physical', provider: 'manual' })
    ]) : [];
    const checkEditions = async (id, expected) => {
      const { editions: rows } = await get(`/api/media/${id}/editions`);
      assert.deepEqual(rows.map(({ id, owned_copies }) => [id, owned_copies.map((copy) => copy.id)]).sort(),
        expected.map(({ editionId, copyId }) => [editionId, [copyId]]).sort());
    };
    let operation;
    const apply = async () => {
      if (!libraryConsolidation) {
        assert.equal((await post('/api/media/merge-apply', merge)).applied, true);
        return;
      }
      const { candidates } = await get(endpoint);
      assert.ok(candidates.some(({ id }) => id === imported.id));
      const { plan } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.deepEqual(plan.blockers, []);
      assert.equal(plan.edition_count, 2);
      assert.equal(plan.owned_copy_count, 2);
      const body = { compared_id: imported.id, fingerprint: plan.fingerprint };
      operation = await post(`${endpoint}/apply`, body);
      assert.deepEqual(await post(`${endpoint}/apply`, body), operation);
      await checkEditions(survivor.id, editions);
    };
    const undo = (expected = 200) => libraryConsolidation
      ? post(`${endpoint}/undo`, { compared_id: imported.id, operation_id: operation.id }, expected)
      : post('/api/media/merge-revert', merge, expected);
    await apply();
    await get(`/api/media/${imported.id}`, 404);

    const assertCurrent = async (mediaId, mediaIds) => {
      const { media, identity: active, memberships } = await readState();
      assert.deepEqual(active, [{ ...identity, media_id: mediaId }]);
      if (libraryConsolidation) {
        assert.equal(initial.memberships.length, 1);
        assert.deepEqual(memberships, initial.memberships.map((row) => ({ ...row, media_id: mediaId })));
        const expected = mediaIds.length === 1 ? editions : [editions[1]];
        await checkEditions(mediaId, expected);
        if (mediaIds.length === 2) await checkEditions(survivor.id, [editions[0]]);
      }
      assert.deepEqual(media.map(({ id }) => id), mediaIds);
      const currentMedia = media.find(({ id }) => id === mediaId);
      assert.equal(currentMedia.import_source, 'bookorbit');
      const current = currentMedia.type_details;
      assert.equal(current.provider_item_id, externalId);
      assert.equal(Number(current.bookorbit_book_id), bookId);
      assert.equal(current.bookorbit_comicvine_id, expectedIds.comicvine);
      assert.equal(current.bookorbit_goodreads_id, expectedIds.goodreads);
      assert.equal(current.bookorbit_metadata_source_provider, metadataSource.provider);
      assert.equal(current.bookorbit_metadata_source_item_id, metadataSource.providerItemId);
      const observations = await observationsFor(mediaId);
      assert.deepEqual(immutableFacts(observations.find(({ id }) => id === originalObservation.id)), immutableFacts(originalObservation));
      assert.ok(observations.every(({ facts, providerConnection, sourceKind }) =>
        sourceKind === 'bookorbit_native' && providerConnection.id === connection.id &&
        facts.identity.externalId === externalId && facts.metadataSource.providerItemId === metadataSource.providerItemId
      ));
      return observations;
    };
    observedYear = 2003;
    await sync(0, 1);
    await sync(0, 1);
    const mergedObservations = await assertCurrent(survivor.id, [survivor.id]);
    const refresh = mergedObservations.find(({ observedMediaPublicId }) => observedMediaPublicId !== imported.public_id);
    assert.equal(refresh.observedMediaPublicId, survivor.public_id);
    assert.notEqual(refresh.fingerprint, originalObservation.fingerprint);
    const mergedControl = await providerControl(survivor.id);
    assert.ok(mergedControl.last_observed_at > originalControl.last_observed_at);
    assert.equal(mergedObservations.length, 3);

    assert.equal((await undo())[libraryConsolidation ? 'undone' : 'reverted'], true);
    const restored = (await readState()).media.find(({ id }) => id === survivor.id);
    assert.deepEqual(restored, originalSurvivor);
    assert.deepEqual(await providerControl(imported.id), mergedControl);
    assert.equal(await providerControl(survivor.id), undefined);
    assert.deepEqual(await observationsFor(survivor.id), []);
    observedYear = 2004;
    await sync(0, 1);
    await sync(0, 1);
    const restoredObservations = await assertCurrent(imported.id, [imported.id, survivor.id]);
    assert.deepEqual(immutableFacts(restoredObservations.find(({ id }) => id === refresh.id)), immutableFacts(refresh));
    assert.equal(restoredObservations.length, 5);
    const mergedIds = new Set(mergedObservations.map(({ id }) => id));
    assert.deepEqual(restoredObservations
      .filter(({ id }) => !mergedIds.has(id))
      .map(({ observedMediaPublicId }) => observedMediaPublicId), [imported.public_id, imported.public_id]);
    assert.deepEqual(nativeYears, [2002, 2003, 2003, 2004, 2004]);
    assert.deepEqual(await observationsFor(survivor.id), []);
    assert.deepEqual((await readState()).media.find(({ id }) => id === survivor.id), originalSurvivor);
    await apply();
    await sync(0, 1);
    await withScope((db) => setCanonicalFieldControl(db, {
      spaceId, mediaId: survivor.id, fieldPath: 'type_details.bookorbit_comicvine_id',
      authority: 'manual', providerWriteMode: 'preserve', locked: true, actorId
    }));
    const blocked = await undo(409);
    if (!libraryConsolidation) assert.equal(blocked.code, 'CANONICAL_FIELD_CONTROL_CONFLICT');
    await assertCurrent(survivor.id, [survivor.id]);
    console.log(libraryConsolidation
      ? 'BookOrbit comic Library Apply, Undo and re-sync preserved both Edition and Owned Copy IDs, catalog and provider IDs, series membership, and provenance.'
      : 'BookOrbit comic re-sync followed canonical merge and Undo, preserving provider identity and provenance.');
  } finally {
    try {
      if (connectionPath) {
        await post('/api/auth/reauthenticate', { password });
        await http.request(`${connectionPath}/status`, {
          method: 'PUT', csrf: true, expected: 200, body: { status: 'archived' }
        });
      }
    } finally {
      server.close();
      if (actorId) {
        await pool.query('DELETE FROM user_sessions WHERE user_id=$1', [actorId]);
        const hash = await bcrypt.hash(randomBytes(32).toString('hex'), 12);
        await pool.query(
          "UPDATE users SET role='user', password=$2, active_space_id=NULL, active_library_id=NULL WHERE id=$1",
          [actorId, hash]
        );
      }
    }
  }
}

main().then(() => main({ libraryConsolidation: true })).catch((error) => {
  console.error(`BookOrbit merge re-sync smoke failed: ${error.stack}`);
  process.exitCode = 1;
}).finally(() => pool.end());
