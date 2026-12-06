const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { Readable, Writable } = require('node:stream');
const { encryptBackup, authenticateBackup } = require('../services/encrypted-postgres-backup');

function collect() {
  const chunks = [];
  const sink = new Writable({ write(chunk, encoding, next) { chunks.push(chunk); next(); } });
  return { sink, result: () => Buffer.concat(chunks) };
}

function stream(buffer, width) {
  return Readable.from((function* () {
    for (let offset = 0; offset < buffer.length; offset += width) yield buffer.subarray(offset, offset + width);
  })());
}

test('encrypted archive framing spans arbitrary chunks and rejects altered KDF metadata', async () => {
  const passphrase = randomBytes(32);
  const dump = Buffer.concat([Buffer.from('PGDMP'), randomBytes(2500)]);
  const archive = collect();
  await encryptBackup(stream(dump, 3), archive.sink, passphrase);
  const encoded = archive.result();
  assert.equal(encoded.includes(dump), false);

  const recovered = collect();
  await authenticateBackup(stream(encoded, 7), recovered.sink, passphrase);
  assert.deepEqual(recovered.result(), dump);

  const altered = Buffer.from(encoded);
  const parameter = altered.indexOf('131072');
  assert.ok(parameter > 0);
  altered[parameter] = 0x39;
  await assert.rejects(authenticateBackup(stream(altered, 5), collect().sink, passphrase),
    /unsupported_archive_header/);
});

test('backup rejects a non-custom input, and truncated and wrong-key archives fail authentication', async () => {
  const passphrase = randomBytes(32);
  await assert.rejects(encryptBackup(stream(Buffer.from('unrelated data'), 4), collect().sink, passphrase),
    /invalid_postgres_dump/);
  const archive = collect();
  await encryptBackup(stream(Buffer.from('PGDMP fixture'), 8), archive.sink, passphrase);
  const bytes = archive.result();
  await assert.rejects(authenticateBackup(stream(bytes, 16), collect().sink, randomBytes(32)),
    /archive_authentication_failed/);
  await assert.rejects(authenticateBackup(stream(bytes.subarray(0, bytes.length - 1), 16), collect().sink, passphrase),
    /invalid_or_truncated_archive|archive_authentication_failed/);
});
