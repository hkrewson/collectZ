const { constants, createReadStream, createWriteStream } = require('node:fs');
const { open, mkdtemp, unlink, rmdir } = require('node:fs/promises');
const { pipeline } = require('node:stream/promises');
const { Writable } = require('node:stream');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { encryptBackup, authenticateBackup, failure } = require('../services/encrypted-postgres-backup');

async function readPassphrase(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  const bytes = Buffer.alloc(1025);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw failure('invalid_passphrase_file_permissions');
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null);
      if (!bytesRead) return Buffer.from(bytes.subarray(0, length));
      length += bytesRead;
    }
    throw failure('invalid_passphrase_length');
  } finally {
    bytes.fill(0);
    await file.close();
  }
}

async function restore(passphrase, signal) {
  const scratch = await mkdtemp(join(tmpdir(), 'collectz-restore-'));
  const dump = join(scratch, 'authenticated.dump');
  try {
    const staging = createWriteStream(dump, { flags: 'wx', mode: 0o600 });
    await authenticateBackup(process.stdin, staging, passphrase, signal);
    await pipeline(createReadStream(dump), process.stdout, { signal });
  } finally {
    try {
      await unlink(dump);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally {
      await rmdir(scratch);
    }
  }
}

async function main(args, signal) {
  const [mode, keyPath] = args;
  if (args.length !== 2 || !['encrypt', 'verify', 'recover'].includes(mode)) {
    throw failure('usage_encrypted_postgres_backup_encrypt_verify_recover_passphrase_file');
  }
  const passphrase = await readPassphrase(keyPath);
  try {
    if (mode === 'encrypt') {
      await encryptBackup(process.stdin, process.stdout, passphrase, signal);
    } else if (mode === 'recover') {
      await restore(passphrase, signal);
    } else {
      await authenticateBackup(process.stdin, new Writable({ write(chunk, encoding, next) { next(); } }),
        passphrase, signal);
      console.log(JSON.stringify({ status: 'verified', payload: 'postgresql-custom' }));
    }
  } finally {
    passphrase.fill(0);
  }
}

const controller = new AbortController();
const interrupt = () => controller.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
main(process.argv.slice(2), controller.signal).catch(error => {
  console.error(error.backupError ? error.message : 'encrypted_backup_io_error');
  process.exitCode = 1;
}).finally(() => {
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
});
