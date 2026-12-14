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
const { seedReviewedEdition, verifyEdition } = require('./work-consolidation-smoke');

async function main({ libraryConsolidation = false, mediaType = 'comic_book' } = {}) {
  const book = mediaType === 'book';
  const author = 'BookOrbit Fixture Author';
  const epubIsbn = '9780140328721';
  const printIsbn = '9780575077010';
  const comicBarcode = '012345678905';
  const directBarcode = comicBarcode + '00311';
  const newsstandBarcode = comicBarcode + '00321';
  const providerField = book ? 'bookorbit_open_library_id' : 'bookorbit_comicvine_id';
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
  const expectedIds = book ? { openLibrary: 'OL123W', goodreads: '123777928' } : { comicvine: '315507', goodreads: '123777928' };
  const metadataSource = book ? { provider: 'openLibrary', providerItemId: expectedIds.openLibrary }
    : { provider: 'comicvine', providerItemId: expectedIds.comicvine };
  const title = book ? 'BookOrbit Fixture Book' : 'Groo: Death and Taxes #3';
  const seriesName = book ? 'BookOrbit Fixture Series' : 'Groo: Death and Taxes';
  const [mime, format, mediaKind, libraryName] = book
    ? ['application/epub+zip', 'epub', 'book', 'Books']
    : ['application/vnd.comicbook+zip', 'cbz', 'comic', 'Comics'];
  let observedYear = 2002;
  const nativeYears = [];
  const server = createServer((req, res) => {
    if (req.url === '/api/v1/opds' && req.headers.authorization ===
      `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`) {
      res.writeHead(200, { 'content-type': 'application/atom+xml' }).end(
        `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:dc="http://purl.org/dc/elements/1.1/">
          <id>urn:bookorbit:merge-smoke</id><title>BookOrbit merge fixture</title>
          <entry><id>${externalId}</id><title>${title}</title>
          <updated>2026-12-12T12:00:00Z</updated>
          ${book ? `<author><name>${author}</name></author><dc:identifier>urn:isbn:${epubIsbn}</dc:identifier><published>2002-12-12T12:00:00Z</published>` : ''}
          <link rel="http://opds-spec.org/acquisition" type="${mime}" href="/download/${bookId}.${format}"/>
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
          bookId, title, libraryName, formats: [format], mediaKind,
          status: 'available', isLead: true, editionName: book ? 'EPUB Edition' : 'Direct Market Edition',
          publishedYear: observedYear, originalPublishedYear: 2002
        },
        linkedBooks: [{
          bookId: bookId + 2, title, libraryName, formats: [format],
          mediaKind, status: 'available', editionName: book ? 'Alternate EPUB' : 'Newsstand Edition'
        }],
        ...(libraryConsolidation && { seriesId: String(bookId + 3), seriesName, seriesIndex: '3' }),
        ...(!book && { comicMetadata: { issueNumber: '3' } }),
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
    const providerControl = async (id, fieldPath = `type_details.${providerField}`) => withScope(async (db) => (await db.query(
      `SELECT authority, provider_write_mode, locked, last_observed_at
         FROM canonical_media_field_controls
        WHERE media_id=$1 AND source_provider_connection_id=$2
          AND field_path=$3`,
      [id, connection.id, fieldPath]
    )).rows[0]);
    const readState = () => withScope(async (db) => ({
      media: (await db.query(
        `SELECT id, public_id, import_source, year, COALESCE(type_details, '{}'::jsonb) AS type_details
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
    const originalIsbnControl = book ? await providerControl(imported.id, 'type_details.isbn') : null;
    assert.equal(originalControl.authority, 'provider');
    const [originalObservation] = await observationsFor(imported.id);
    const immutableFacts = ({ id, fingerprint, observedMediaPublicId, facts }) => ({
      id, fingerprint, observedMediaPublicId, facts
    });
    assert.equal(originalObservation.observedMediaPublicId, imported.public_id);
    assert.deepEqual(originalObservation.facts.metadataSource, metadataSource);
    assert.equal(originalObservation.facts.editionGroup?.providerGroupId, bookId + 1);

    const localDetails = book ? { author, isbn: printIsbn } : {};
    const survivor = await post('/api/media', {
      title, media_type: mediaType,
      ...(book && { year: 2012, owned_formats: ['hardcover'], type_details: localDetails })
    }, 201);
    const originalSurvivor = (await readState()).media.find(({ id }) => id === survivor.id);
    assert.notEqual(originalSurvivor.import_source, 'bookorbit');
    const merge = { canonical_id: survivor.id, duplicate_id: imported.id };
    const endpoint = `/api/media/${survivor.id}/consolidation`;
    if (libraryConsolidation) {
      const { plan } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.equal(plan.edition_count, 0);
      assert.equal(plan.owned_copy_count, 0);
      assert.deepEqual(plan.blockers, []);
      const contradictory = book ? { ...localDetails, bookorbit_book_id: String(bookId + 10) } : { issue_number: '4' };
      await withScope((db) => db.query('UPDATE media SET type_details=$2::jsonb WHERE id=$1', [survivor.id, contradictory]));
      const { plan: conflict } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.match(conflict.blockers[0], book ? /provider identifiers conflict/i : /issue.*conflict/i);
      await post(`${endpoint}/apply`, { compared_id: imported.id, fingerprint: conflict.fingerprint }, 409);
      await withScope((db) => db.query('UPDATE media SET type_details=$2::jsonb WHERE id=$1', [survivor.id, localDetails]));
      await withScope(async (db) => {
        await db.query('UPDATE media SET tmdb_id=$1 WHERE id=ANY($2::int[])', [bookId, [imported.id, survivor.id]]);
        await db.query("UPDATE media SET title='Another Work' WHERE id=$1", [survivor.id]);
      });
      const { plan: differentTitle } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.ok(differentTitle.blockers.some((message) => message.includes(book ? 'matching book titles' : 'matching titles')));
      await post(`${endpoint}/apply`, { compared_id: imported.id, fingerprint: differentTitle.fingerprint }, 409);
      await withScope(async (db) => {
        await db.query('UPDATE media SET tmdb_id = NULL WHERE id=ANY($1::int[])', [[imported.id, survivor.id]]);
        await db.query('UPDATE media SET title=$2 WHERE id=$1', [survivor.id, title]);
      });
    }
    if (book) {
      const alternate = await withScope(async (db) => (await db.query(
        `INSERT INTO external_media_identities (space_id, provider_connection_id, identity_kind, external_id_raw, external_id_normalized, media_id)
         VALUES ($1,$2,'book',$3,$3,$4) RETURNING id`,
        [spaceId, connection.id, `urn:bookorbit:book:${bookId + 10}`, survivor.id]
      )).rows[0].id);
      const { plan: twoIdentities } = await get(`${endpoint}?candidate_id=${imported.id}`);
      assert.match(twoIdentities.blockers[0], /one active BookOrbit catalog identity/);
      await post(`${endpoint}/apply`, { compared_id: imported.id, fingerprint: twoIdentities.fingerprint }, 409);
      await withScope((db) => db.query('DELETE FROM external_media_identities WHERE id=$1', [alternate]));

      const { id: siblingLibraryId } = await post('/api/libraries', { name: 'Sibling Work fixture' }, 201);
      const sibling = await post(`/api/media?library_id=${siblingLibraryId}`, { title, media_type: mediaType, type_details: localDetails }, 201);
      // Creating a library selects it. Restore this disposable admin's original fixture scope.
      // Global admins can only use the normal library switch endpoint during support sessions.
      await pool.query('UPDATE users SET active_library_id=$2 WHERE id=$1', [actorId, libraryId]);
      assert.equal((await get('/api/auth/scope')).active_library_id, libraryId);
      await get(`${endpoint}?candidate_id=${sibling.id}`, 404);
      const { candidates } = await get(endpoint);
      assert(!candidates.some(({ id }) => id === sibling.id));
      await http.request(`/api/media/${sibling.id}?library_id=${siblingLibraryId}`, { method: 'DELETE', csrf: true, expected: 200 });
      await post(`/api/libraries/${siblingLibraryId}/archive`, { confirm_name: 'Sibling Work fixture' });
    }
    const scope = { spaceId, libraryId };
    const editions = libraryConsolidation ? await withScope(async (db) => [
      await seedReviewedEdition(db, scope, actorId, survivor.id, {
        workKind: mediaType, label: book ? 'Hardcover' : 'Direct Market', format: book ? 'hardcover' : 'paper',
        provider: 'manual', isbn: book ? printIsbn : null, upc: book ? null : directBarcode
      }),
      await seedReviewedEdition(db, scope, actorId, imported.id, {
        workKind: mediaType, label: book ? 'EPUB' : 'Newsstand', format: book ? 'EPUB' : 'paper',
        provider: 'manual', isbn: book ? epubIsbn : null, upc: book ? null : newsstandBarcode
      })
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
      if (book) {
        assert.deepEqual(plan.editions.flatMap(({ identifiers }) => identifiers.filter(({ scheme }) => scheme === 'isbn').map(({ value }) => value)).sort(),
          [printIsbn, epubIsbn].sort());
      }
      const body = { compared_id: imported.id, fingerprint: plan.fingerprint };
      operation = await post(`${endpoint}/apply`, body);
      assert.deepEqual(await post(`${endpoint}/apply`, body), operation);
      await checkEditions(survivor.id, editions);
      await withScope(async (db) => {
        for (const edition of editions) await verifyEdition(db, edition, editions[0].workId);
      });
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
        await withScope(async (db) => {
          for (const edition of editions) {
            await verifyEdition(db, edition, mediaIds.length === 1 ? editions[0].workId : edition.workId);
          }
        });
      }
      assert.deepEqual(media.map(({ id }) => id), mediaIds);
      const currentMedia = media.find(({ id }) => id === mediaId);
      assert.equal(currentMedia.import_source, 'bookorbit');
      const current = currentMedia.type_details;
      if (book) {
        assert.equal(current.isbn, mediaId === survivor.id ? printIsbn : epubIsbn);
        assert.equal(currentMedia.year, mediaId === survivor.id ? 2012 : 2002);
      }
      assert.equal(current.provider_item_id, externalId);
      assert.equal(Number(current.bookorbit_book_id), bookId);
      assert.equal(current[providerField], book ? expectedIds.openLibrary : expectedIds.comicvine);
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
    if (book) assert.equal((await providerControl(survivor.id, 'type_details.isbn')).provider_write_mode, 'preserve');
    assert.equal(mergedObservations.length, 3);

    assert.equal((await undo())[libraryConsolidation ? 'undone' : 'reverted'], true);
    const restored = (await readState()).media.find(({ id }) => id === survivor.id);
    assert.deepEqual(restored, originalSurvivor);
    assert.deepEqual(await providerControl(imported.id), mergedControl);
    assert.equal(await providerControl(survivor.id), undefined);
    if (book) {
      const restoredIsbnControl = await providerControl(imported.id, 'type_details.isbn');
      assert.equal(restoredIsbnControl.provider_write_mode, originalIsbnControl.provider_write_mode);
      assert.equal(await providerControl(survivor.id, 'type_details.isbn'), undefined);
    }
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
      spaceId, mediaId: survivor.id, fieldPath: `type_details.${providerField}`,
      authority: 'manual', providerWriteMode: 'preserve', locked: true, actorId
    }));
    const blocked = await undo(409);
    if (!libraryConsolidation) assert.equal(blocked.code, 'CANONICAL_FIELD_CONTROL_CONFLICT');
    await assertCurrent(survivor.id, [survivor.id]);
    if (libraryConsolidation) {
      const [printEdition, otherEdition] = editions;
      const duplicate = await withScope((db) => seedReviewedEdition(db, scope, actorId, survivor.id, {
        workKind: mediaType, label: book ? 'Hardcover duplicate' : 'Direct Market duplicate',
        format: book ? 'hardcover' : 'paper', provider: 'file_import',
        isbn: book ? epubIsbn : null, upc: book ? null : comicBarcode
      }));
      const editionEndpoint = `/api/media/${survivor.id}/edition-consolidation`;
      const reviewGroup = (survivorEdition) => {
        const pair = (edition) => ({ survivor_id: survivorEdition.editionId, compared_id: edition.editionId });
        return {
          preview: async (edition) => (await get(`${editionEndpoint}?${new URLSearchParams(pair(edition))}`)).review,
          commit: (edition, review, expected = 200) => post(`${editionEndpoint}/apply`, {
            ...pair(edition), fingerprint: review.fingerprint, confirmed_same_release: true
          }, expected)
        };
      };
      const { preview, commit } = reviewGroup(printEdition);
      const distinctRelease = await preview(otherEdition);
      assert(distinctRelease.blockers.some((message) => message.includes(book ? 'same reviewed format' : 'conflicting release barcodes')));
      await commit(otherEdition, distinctRelease, 409);
      const blockedDuplicate = await preview(duplicate);
      assert(blockedDuplicate.blockers.some((message) => message.includes(book ? 'conflicting ISBNs' : 'five-digit supplement')));
      await commit(duplicate, blockedDuplicate, 409);
      await withScope((db) => db.query(
        `UPDATE collection_object_identifiers SET identifier_scheme=$2, identifier_value_raw=$3,
          identifier_value_normalized=$3 WHERE id=$1`,
        [duplicate.identifierId, book ? 'isbn.10' : 'gs1.ean', book ? '0575077018' : '0' + directBarcode]
      ));
      await commit(duplicate, blockedDuplicate, 409);

      const readGrouped = async () => {
        const { editions: rows } = await get(`/api/media/${survivor.id}/editions`);
        return rows.map(({ id, owned_copies }) => [id, owned_copies.map((copy) => copy.id).sort()]).sort();
      };
      const assertInventory = async (inventory) => {
        await withScope(async (db) => {
          for (const edition of inventory) await verifyEdition(db, edition, printEdition.workId);
        });
        const { media, identity: active, memberships } = await readState();
        assert.deepEqual(media.map(({ id }) => id), [survivor.id]);
        assert.deepEqual(active, [{ ...identity, media_id: survivor.id }]);
        assert.equal(media[0].type_details[providerField], book ? expectedIds.openLibrary : expectedIds.comicvine);
        assert.deepEqual(memberships, initial.memberships.map((row) => ({ ...row, media_id: survivor.id })));
        const observations = await observationsFor(survivor.id);
        assert.deepEqual(immutableFacts(observations.find(({ id }) => id === originalObservation.id)), immutableFacts(originalObservation));
      };
      const verifyGrouping = async (root, compared, separate) => {
        const action = reviewGroup(root);
        const reviewed = await action.preview(compared);
        const groupedCopies = [root.copyId, compared.copyId].sort();
        assert.deepEqual(reviewed.blockers, []);
        assert.deepEqual(reviewed.copies.map(({ id }) => id).sort(), groupedCopies);
        const receipt = await action.commit(compared, reviewed);
        assert.deepEqual(await action.commit(compared, reviewed), receipt);
        const separateRows = separate.map(({ editionId, copyId }) => [editionId, [copyId]]);
        const grouped = [[root.editionId, groupedCopies], ...separateRows].sort();
        const inventory = [root, compared, ...separate];
        const restored = inventory.map(({ editionId, copyId }) => [editionId, [copyId]]).sort();
        assert.deepEqual(await readGrouped(), grouped);
        for (let repeat = 0; repeat < 2; repeat += 1) {
          await sync(0, 1);
          assert.deepEqual(await readGrouped(), grouped);
          await assertInventory(inventory);
        }
        assert.equal((await post(`${editionEndpoint}/undo`, { operation_id: receipt.id })).undone, true);
        assert.deepEqual(await readGrouped(), restored);
        for (let repeat = 0; repeat < 2; repeat += 1) {
          await sync(0, 1);
          assert.deepEqual(await readGrouped(), restored);
          await assertInventory(inventory);
        }
      };
      await verifyGrouping(printEdition, duplicate, [otherEdition]);
      if (book) {
        const [epubDuplicate, pdf, genericDigital, unidentifiedEpub] = await withScope(async (db) => {
          const seed = (label, format, isbn) => seedReviewedEdition(db, scope, actorId, survivor.id, {
            workKind: mediaType, label, format, formatLabel: format, provider: 'file_import', isbn
          });
          return [
            await seed('EPUB duplicate', 'epub', epubIsbn),
            await seed('PDF', 'PDF', epubIsbn),
            await seed('Unspecified digital', 'digital', epubIsbn),
            await seed('EPUB without ISBN', 'epub', null)
          ];
        });
        const digitalGroup = reviewGroup(otherEdition);
        for (const unsupported of [pdf, genericDigital]) {
          const review = await digitalGroup.preview(unsupported);
          assert(review.blockers.some((message) => message.includes('same reviewed format')));
          await digitalGroup.commit(unsupported, review, 409);
        }
        assert((await digitalGroup.preview(unidentifiedEpub)).blockers.some((message) => message.includes('same valid ISBN')));
        await verifyGrouping(otherEdition, epubDuplicate, [printEdition, duplicate, pdf, genericDigital, unidentifiedEpub]);
        console.log('Digital Book Edition Apply, Undo and repeated BookOrbit re-sync preserved both EPUB copies, separate formats, identifiers, and source observations.');
      }
      console.log(book
        ? 'Book Edition Apply, Undo and repeated BookOrbit re-sync preserved both hardcover copies, the separate EPUB, identifiers, and source observations.'
        : 'Comic Edition Apply, Undo and repeated BookOrbit re-sync preserved both Direct Market copies, the separate Newsstand Edition, identifiers, and source observations.');
    }
    console.log(libraryConsolidation
       ? `BookOrbit ${book ? 'book' : 'comic'} Library Apply, Undo and re-sync preserved both Edition and Owned Copy IDs, catalog and provider IDs, series membership, and provenance.`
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

main().then(() => main({ libraryConsolidation: true })).then(() => main({ libraryConsolidation: true, mediaType: 'book' })).catch((error) => {
  console.error(`BookOrbit merge re-sync smoke failed: ${error.stack}`);
  process.exitCode = 1;
}).finally(() => pool.end());
