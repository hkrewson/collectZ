'use strict';

const assert = require('assert');
const pool = require('../db/pool');
const { withAuthorizedScopeTransaction } = require('../db/scopeBroker');
const { buildBrowserCaptureMapping, applyBrowserCaptureMapping } = require('../services/browserCaptureMapping');

function fixture(status, productId, imdbId) {
  return buildBrowserCaptureMapping({
    contract: 'collectz.bluray_collection_item.v1',
    extension_version: '0.3.3',
    source: 'browser_extension',
    client_source: 'browser-extension',
    adapter: 'bluray',
    url: `https://www.blu-ray.com/movies/Status-Smoke/${productId}/`,
    canonical_url: `https://www.blu-ray.com/movies/Status-Smoke/${productId}/`,
    captured_at: '2026-11-28T18:00:00.000Z',
    identifiers: { bluray_product_id: productId, imdb_id: imdbId, upc: `000000${productId}` },
    page_metadata: {
      collection_status: status,
      release_title: `Status smoke ${status}`,
      edition: 'Blu-ray',
      media_format: 'Blu-ray',
      release_details: { year: '2026', runtime: '100 min' },
      pricing: { used: { amount: 9.99, currency: 'USD', display: '$9.99' } }
    }
  });
}

async function main() {
  const scopeResult = await pool.query(
    `SELECT l.id AS library_id, l.space_id, sm.user_id AS actor_id
       FROM libraries l
       JOIN space_memberships sm ON sm.space_id = l.space_id
      WHERE l.archived_at IS NULL
      ORDER BY CASE sm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, l.id
      LIMIT 1`
  );
  const scope = scopeResult.rows[0];
  assert.ok(scope, 'status mapping smoke requires one active library with a workspace member');
  const rollback = new Error('BLURAY_STATUS_MAPPING_SMOKE_ROLLBACK');
  let report;
  try {
    await withAuthorizedScopeTransaction(
      pool,
      { spaceId: Number(scope.space_id), libraryId: Number(scope.library_id) },
      Number(scope.actor_id),
      async (client) => {
        const outcomes = {};
        const statuses = [
          ['Owned', 'owned'],
          ['Wishlist', 'wishlist'],
          ['Ordered', 'ordered'],
          ['Watched', 'watched']
        ];
        for (let index = 0; index < statuses.length; index += 1) {
          const [providerStatus, disposition] = statuses[index];
          const productId = String(930000 + index);
          const capture = await client.query(
            `INSERT INTO capture_items (title, capture_type, object_type, source_context, library_id, space_id, created_by)
             VALUES ($1,'manual_note','movie',$2::jsonb,$3,$4,$5) RETURNING id`,
            [`Status smoke ${providerStatus}`, JSON.stringify({ adapter: 'bluray', source: 'browser_extension' }),
              scope.library_id, scope.space_id, scope.actor_id]
          );
          const media = await client.query(
            `INSERT INTO media (title, media_type, library_id, space_id, owned_formats, added_by)
             VALUES ($1,'movie',$2,$3,ARRAY[]::text[],$4) RETURNING id`,
            [`Status smoke ${providerStatus}`, scope.library_id, scope.space_id, scope.actor_id]
          );
          const result = await applyBrowserCaptureMapping({
            db: client,
            mediaId: media.rows[0].id,
            mapping: fixture(providerStatus, productId, `tt99${productId}`),
            captureItemId: capture.rows[0].id,
            actorUserId: Number(scope.actor_id)
          });
          assert.strictEqual(result.collection_disposition, disposition);
          assert.ok(result.ownership?.edition?.id);
          assert.strictEqual(Boolean(result.ownership?.owned_copy), disposition === 'owned');
          assert.strictEqual(Boolean(result.wanted_item), ['wishlist', 'ordered'].includes(disposition));
          assert.strictEqual(Boolean(result.watched_state), disposition === 'watched');
          const compatibility = await client.query(
            `SELECT owned_formats, upc, estimated_value_low,
                    (SELECT COUNT(*)::int FROM media_variants WHERE media_id = media.id) AS variants
               FROM media WHERE id = $1`,
            [media.rows[0].id]
          );
          if (disposition === 'owned') {
            assert.deepStrictEqual(compatibility.rows[0].owned_formats, ['bluray']);
            assert.strictEqual(compatibility.rows[0].variants, 1);
          } else {
            assert.deepStrictEqual(compatibility.rows[0].owned_formats, []);
            assert.strictEqual(compatibility.rows[0].upc, null);
            assert.strictEqual(compatibility.rows[0].estimated_value_low, null);
            assert.strictEqual(compatibility.rows[0].variants, 0);
          }
          outcomes[disposition] = result;
        }
        const counts = await client.query(
          `SELECT
             (SELECT COUNT(*)::int FROM owned_copies WHERE id = $1) AS owned_copies,
             (SELECT COUNT(*)::int FROM wanted_items WHERE id IN ($2,$3)) AS acquisition_intents,
             (SELECT COUNT(*)::int FROM collection_work_user_states WHERE id = $4) AS watched_states`,
          [outcomes.owned.ownership.owned_copy.id, outcomes.wishlist.wanted_item.id,
            outcomes.ordered.wanted_item.id, outcomes.watched.watched_state.id]
        );
        assert.deepStrictEqual(counts.rows[0], { owned_copies: 1, acquisition_intents: 2, watched_states: 1 });
        report = {
          ok: true,
          migration: 156,
          exact_edition_for_every_importable_status: true,
          owned_copy_only_for_owned: true,
          exact_edition_acquisition_intents: 2,
          positive_watched_state: true,
          non_owned_compatibility_ownership_unchanged: true
        };
        throw rollback;
      }
    );
  } catch (error) {
    if (error !== rollback) throw error;
  } finally {
    await pool.end();
  }
  console.log(JSON.stringify(report, null, 2));
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
