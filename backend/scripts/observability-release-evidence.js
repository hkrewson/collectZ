#!/usr/bin/env node

'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..', '..');
const appMeta = require(path.join(repoRoot, 'app-meta.json'));

const outputPath = process.env.OBSERVABILITY_EVIDENCE_OUTPUT
  ? path.resolve(process.env.OBSERVABILITY_EVIDENCE_OUTPUT)
  : path.join(repoRoot, 'artifacts', 'observability-evidence', 'observability-release-evidence.json');
const mainStackHealthUrl = String(
  process.env.OBSERVABILITY_HEALTH_URL
  || (process.env.RELEASE_PREFLIGHT_BASE_URL ? `${process.env.RELEASE_PREFLIGHT_BASE_URL.replace(/\/+$/, '')}/api/health` : '')
  || 'http://localhost:3201/api/health'
);

const ciBuildComposePath = path.join(repoRoot, '.ci', 'docker-compose.build.yml');
const ciPlatformComposePath = path.join(repoRoot, '.ci', 'docker-compose.platform.yml');
const releaseComposeProject = String(process.env.RELEASE_COMPOSE_PROJECT || 'collectz-private').trim();
const releaseComposeExtraFiles = String(process.env.RELEASE_COMPOSE_EXTRA_FILES || 'docker-compose.localhost.yml')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);
const dockerBase = [
  'compose',
  ...(releaseComposeProject ? ['-p', releaseComposeProject] : []),
  '--env-file',
  '.env',
  '-f',
  'docker-compose.yml',
  ...releaseComposeExtraFiles.flatMap((filePath) => ['-f', filePath]),
  ...(fs.existsSync(ciBuildComposePath) ? ['-f', '.ci/docker-compose.build.yml'] : []),
  ...(fs.existsSync(ciPlatformComposePath) ? ['-f', '.ci/docker-compose.platform.yml'] : [])
];
let restoreEnv = {
  APP_VERSION: appMeta.version,
  LOG_EXPORT_BACKEND: 'off',
  LOG_EXPORT_HOST: '127.0.0.1',
  LOG_EXPORT_PORT: '12201',
  LOG_EXPORT_DEBUG: '0',
  LOG_EXPORT_SETTINGS_READ_ONLY: 'false'
};
const auxiliaryStacks = Object.freeze({
  monitoring: {
    project: 'collectz-observability-monitoring',
    file: 'ops/monitoring/docker-compose.monitoring.yml'
  },
  graylog: {
    project: 'collectz-observability-graylog',
    file: 'ops/logging/docker-compose.graylog.yml'
  },
  loki: {
    project: 'collectz-observability-loki',
    file: 'ops/logging/docker-compose.loki.yml'
  },
  syslog: {
    project: 'collectz-observability-syslog',
    file: 'ops/logging/docker-compose.syslog.yml'
  }
});

function smokeEnv(overrides = {}) {
  return {
    APP_VERSION: appMeta.version,
    LOG_EXPORT_SETTINGS_READ_ONLY: 'true',
    LOG_EXPORT_DEBUG: '0',
    ...overrides
  };
}

function runProcess(command, args, { env = process.env, cwd = repoRoot } = {}) {
  return spawnSync(command, args, {
    cwd,
    env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  });
}

function randomRuntimeSecret(prefix = 'collectz') {
  return `${prefix}-${crypto.randomBytes(12).toString('hex')}!A9`;
}

function sanitizeText(value) {
  return String(value || '')
    .replace(/(ADMIN_PASSWORD=)\\?"[^"\\]*(?:\\.[^"\\]*)*\\?"/g, '$1"[REDACTED]"')
    .replace(/(GRAYLOG_PASSWORD=)\\?"[^"\\]*(?:\\.[^"\\]*)*\\?"/g, '$1"[REDACTED]"')
    .replace(/(ADMIN_PASSWORD=)"[^"]*"/g, '$1"[REDACTED]"')
    .replace(/(GRAYLOG_PASSWORD=)"[^"]*"/g, '$1"[REDACTED]"')
    .replace(/(-u\s+[^:\s]+:)([^\s]+)/g, '$1[REDACTED]')
    .replace(/(Authorization:\s*basic\s+)([A-Za-z0-9+/=]+)/gi, '$1[REDACTED]');
}

function automatedResult(name, command, args, result, startedAt, durationMs) {
  return {
    name,
    kind: 'automated',
    status: result.status === 0 ? 'passed' : 'failed',
    command: sanitizeText([command, ...args].join(' ')),
    startedAt,
    durationMs,
    exitCode: result.status,
    stdout: sanitizeText(String(result.stdout || '')),
    stderr: sanitizeText(String(result.stderr || ''))
  };
}

function summarize(checks) {
  return checks.reduce((acc, check) => {
    acc.total += 1;
    acc[check.status] = (acc[check.status] || 0) + 1;
    return acc;
  }, { total: 0, passed: 0, failed: 0, blocked: 0, skipped: 0 });
}

function runCommand(name, command, args, options = {}) {
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const result = runProcess(command, args, options);
  const durationMs = Date.now() - startMs;
  return automatedResult(name, command, args, result, startedAt, durationMs);
}

function dockerCommand(name, args, options = {}) {
  return runCommand(name, 'docker', args, options);
}

function auxiliaryComposeArgs(stackName, ...args) {
  const stack = auxiliaryStacks[stackName];
  if (!stack) throw new Error(`Unknown auxiliary observability stack: ${stackName}`);
  return ['compose', '-p', stack.project, '-f', stack.file, ...args];
}

function auxiliaryDockerCommand(name, stackName, args, options = {}) {
  return dockerCommand(name, auxiliaryComposeArgs(stackName, ...args), options);
}

function auxiliaryScriptEnv(stackName) {
  const stack = auxiliaryStacks[stackName];
  if (!stack) throw new Error(`Unknown auxiliary observability stack: ${stackName}`);
  const ephemeralPortEnv = {
    monitoring: {
      PROMETHEUS_HOST_PORT: '0',
      GRAFANA_HOST_PORT: '0'
    },
    graylog: {
      GRAYLOG_HTTP_HOST_PORT: '0',
      GRAYLOG_GELF_HOST_PORT: '0'
    },
    loki: {
      LOKI_HOST_PORT: '0'
    },
    syslog: {
      SYSLOG_HOST_PORT: '0'
    }
  };
  return {
    ...process.env,
    COMPOSE_PROJECT_NAME: stack.project,
    ...ephemeralPortEnv[stackName]
  };
}

function resolveAuxiliaryPublishedPort(stackName, service, containerPort) {
  const result = runProcess('docker', auxiliaryComposeArgs(stackName, 'port', service, String(containerPort)), {
    env: auxiliaryScriptEnv(stackName)
  });
  if (result.status !== 0) return '';
  const match = String(result.stdout || '').trim().match(/:(\d+)$/);
  return match ? match[1] : '';
}

function inspectContainer(containerId) {
  const result = runProcess('docker', [
    'inspect',
    containerId,
    '--format',
    '{{json .State}}|{{json .NetworkSettings.Networks}}'
  ]);
  if (result.status !== 0) return null;
  const [stateJson, networksJson] = String(result.stdout || '').trim().split('|');
  try {
    return {
      state: JSON.parse(stateJson || '{}'),
      networks: JSON.parse(networksJson || '{}')
    };
  } catch (_error) {
    return null;
  }
}

function captureBackendRestoreEnv(containerId) {
  const result = runProcess('docker', ['inspect', containerId, '--format', '{{json .Config.Env}}']);
  if (result.status !== 0) return null;
  try {
    const entries = JSON.parse(String(result.stdout || '[]'));
    const values = Object.fromEntries(entries.map((entry) => {
      const separator = String(entry).indexOf('=');
      return separator < 0
        ? [String(entry), '']
        : [String(entry).slice(0, separator), String(entry).slice(separator + 1)];
    }));
    return {
      APP_VERSION: appMeta.version,
      LOG_EXPORT_BACKEND: values.LOG_EXPORT_BACKEND || 'off',
      LOG_EXPORT_HOST: values.LOG_EXPORT_HOST || '127.0.0.1',
      LOG_EXPORT_PORT: values.LOG_EXPORT_PORT || '12201',
      LOG_EXPORT_DEBUG: values.LOG_EXPORT_DEBUG || '0',
      LOG_EXPORT_SETTINGS_READ_ONLY: values.LOG_EXPORT_SETTINGS_READ_ONLY || 'false'
    };
  } catch (_error) {
    return null;
  }
}

function assertCanonicalStackReady() {
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  const services = ['db', 'backend', 'frontend'];
  const serviceState = [];
  let applicationNetwork = '';
  for (const service of services) {
    const psResult = runProcess('docker', [...dockerBase, 'ps', '-q', service]);
    const containerId = String(psResult.stdout || '').trim().split(/\s+/).find(Boolean);
    if (psResult.status !== 0 || !containerId) {
      return {
        name: 'canonical_stack_preflight',
        kind: 'automated',
        status: 'failed',
        startedAt,
        durationMs: Date.now() - startMs,
        exitCode: 1,
        stdout: '',
        stderr: `Canonical Compose service is unavailable: ${service}`
      };
    }
    const inspection = inspectContainer(containerId);
    const health = inspection?.state?.Health?.Status || null;
    const running = inspection?.state?.Running === true;
    if (!running || (health && health !== 'healthy')) {
      return {
        name: 'canonical_stack_preflight',
        kind: 'automated',
        status: 'failed',
        startedAt,
        durationMs: Date.now() - startMs,
        exitCode: 1,
        stdout: '',
        stderr: `Canonical Compose service is not ready: ${service}`
      };
    }
    const networkNames = Object.keys(inspection?.networks || {});
    if (service === 'backend') {
      applicationNetwork = networkNames.find((name) => /_internal$/.test(name)) || networkNames[0] || '';
      const capturedRestoreEnv = captureBackendRestoreEnv(containerId);
      if (!capturedRestoreEnv) {
        return {
          name: 'canonical_stack_preflight',
          kind: 'automated',
          status: 'failed',
          startedAt,
          durationMs: Date.now() - startMs,
          exitCode: 1,
          stdout: '',
          stderr: 'Canonical backend runtime configuration could not be captured safely'
        };
      }
      restoreEnv = capturedRestoreEnv;
    }
    serviceState.push({ service, running: true, health: health || 'not_configured' });
  }

  const healthResult = runProcess('curl', ['-fsS', mainStackHealthUrl]);
  let healthPayload = null;
  try {
    healthPayload = JSON.parse(String(healthResult.stdout || '{}'));
  } catch (_error) {
    healthPayload = null;
  }
  if (healthResult.status !== 0 || healthPayload?.status !== 'ok' || !applicationNetwork) {
    return {
      name: 'canonical_stack_preflight',
      kind: 'automated',
      status: 'failed',
      startedAt,
      durationMs: Date.now() - startMs,
      exitCode: 1,
      stdout: '',
      stderr: !applicationNetwork
        ? 'Canonical application network could not be resolved'
        : 'Canonical application health endpoint is unavailable'
    };
  }

  process.env.APP_DOCKER_NETWORK = applicationNetwork;
  return {
    name: 'canonical_stack_preflight',
    kind: 'automated',
    status: 'passed',
    startedAt,
    durationMs: Date.now() - startMs,
    exitCode: 0,
    stdout: JSON.stringify({
      composeProject: releaseComposeProject,
      healthOrigin: new URL(mainStackHealthUrl).origin,
      applicationNetwork,
      services: serviceState
    }),
    stderr: ''
  };
}

function cleanupAuxiliaryStacks() {
  const steps = Object.keys(auxiliaryStacks).map((stackName) => auxiliaryDockerCommand(
    `cleanup_${stackName}`,
    stackName,
    ['down', '-v', '--remove-orphans']
  ));
  return automatedComposite('auxiliary_stack_cleanup', steps);
}

function graylogRootSecretSha2(rootSecret) {
  return crypto.hash('sha256', rootSecret, 'hex');
}

function graylogStackEnv(rootSecret, passwordSecret) {
  return {
    ...auxiliaryScriptEnv('graylog'),
    GRAYLOG_PASSWORD_SECRET: passwordSecret,
    GRAYLOG_ROOT_PASSWORD_SHA2: graylogRootSecretSha2(rootSecret),
    GRAYLOG_HTTP_EXTERNAL_URI: 'http://127.0.0.1:9000/'
  };
}

function waitForMainStackHealth(name, attempts = 20, delaySeconds = 1) {
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  let lastResult = null;
  for (let index = 0; index < attempts; index += 1) {
    lastResult = runProcess('curl', ['-fsS', mainStackHealthUrl]);
    if (lastResult.status === 0) {
      try {
        const parsed = JSON.parse(String(lastResult.stdout || '{}'));
        if (parsed && parsed.status === 'ok') {
          return automatedResult(
            name,
            'curl',
            ['-fsS', mainStackHealthUrl],
            lastResult,
            startedAt,
            Date.now() - startMs
          );
        }
      } catch (_error) {
        // Keep retrying until the endpoint returns valid health JSON.
      }
    }
    if (index < attempts - 1) {
      runProcess('sleep', [String(delaySeconds)]);
    }
  }
  return automatedResult(
    name,
    'curl',
    ['-fsS', mainStackHealthUrl],
    lastResult || { status: 1, stdout: '', stderr: 'health check did not execute' },
    startedAt,
    Date.now() - startMs
  );
}

function waitForGraylogReady(name, password, attempts = 120, delaySeconds = 2) {
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  let lastResult = null;
  const publishedPort = resolveAuxiliaryPublishedPort('graylog', 'graylog', 9000);
  if (!publishedPort) {
    return automatedResult(
      name,
      'docker',
      auxiliaryComposeArgs('graylog', 'port', 'graylog', '9000'),
      { status: 1, stdout: '', stderr: 'Graylog evidence port could not be resolved' },
      startedAt,
      Date.now() - startMs
    );
  }
  const args = [
    '-fsS',
    '-u',
    `admin:${password}`,
    '-H',
    'X-Requested-By: collectz-evidence',
    `http://localhost:${publishedPort}/api/system/inputs`
  ];
  for (let index = 0; index < attempts; index += 1) {
    lastResult = runProcess('curl', args);
    if (lastResult.status === 0) {
      return automatedResult(name, 'curl', args, lastResult, startedAt, Date.now() - startMs);
    }
    if (index < attempts - 1) {
      runProcess('sleep', [String(delaySeconds)]);
    }
  }
  return automatedResult(
    name,
    'curl',
    args,
    lastResult || { status: 1, stdout: '', stderr: 'graylog readiness check did not execute' },
    startedAt,
    Date.now() - startMs
  );
}

function backendRebuildCheck(name, envOverrides) {
  const env = { ...process.env, ...envOverrides };
  return runCommand(
    name,
    'docker',
    [...dockerBase, 'up', '-d', '--build', 'backend'],
    { env }
  );
}

function createTempAdmin() {
  const suffix = Date.now();
  const email = `observability-evidence-${suffix}@example.com`;
  const password = randomRuntimeSecret('collectz-admin');
  const script = [
    'const bcrypt=require("bcrypt");',
    'const pool=require("./db/pool");',
    'const { ensureUserDefaultScope } = require("./services/libraries");',
    '(async()=>{',
    `const email=${JSON.stringify(email)};`,
    `const password=${JSON.stringify(password)};`,
    'const hash=await bcrypt.hash(password,12);',
    'const result=await pool.query("INSERT INTO users (email, password, name, role, email_verified, email_verified_at) VALUES ($1,$2,$3,$4,true,NOW()) RETURNING id,email",[email,hash,"Observability Evidence Admin","admin"]);',
    'await ensureUserDefaultScope(result.rows[0].id);',
    'console.log(JSON.stringify({id: result.rows[0].id, email, password}));',
    'await pool.end();',
    '})().catch(async (error)=>{ console.error(error); try { await pool.end(); } catch (_) {} process.exit(1); });'
  ].join('');
  const result = runProcess('docker', [...dockerBase, 'exec', '-T', 'backend', 'node', '-e', script]);
  if (result.status !== 0) {
    throw new Error(`Temp admin bootstrap failed: ${String(result.stderr || result.stdout || '').trim()}`);
  }
  const parsed = JSON.parse(String(result.stdout || '{}').trim());
  return {
    id: Number(parsed.id),
    email: parsed.email,
    password: parsed.password
  };
}

function cleanupTempAdmin(userId) {
  if (!Number.isFinite(Number(userId)) || Number(userId) <= 0) return;
  const script = [
    'const pool=require("./db/pool");',
    '(async()=>{',
    `const userId=${Number(userId)};`,
    'await pool.query("DELETE FROM media WHERE library_id IN (SELECT id FROM libraries WHERE created_by = $1)",[userId]).catch(()=>{});',
    'await pool.query("DELETE FROM invites WHERE created_by = $1 OR used_by = $1",[userId]).catch(()=>{});',
    'await pool.query("DELETE FROM library_memberships WHERE user_id = $1",[userId]).catch(()=>{});',
    'await pool.query("DELETE FROM library_memberships WHERE library_id IN (SELECT id FROM libraries WHERE created_by = $1)",[userId]).catch(()=>{});',
    'await pool.query("DELETE FROM libraries WHERE created_by = $1",[userId]).catch(()=>{});',
    'await pool.query("DELETE FROM space_memberships WHERE user_id = $1",[userId]).catch(()=>{});',
    'await pool.query("DELETE FROM users WHERE id = $1",[userId]).catch(()=>{});',
    'await pool.end();',
    '})().catch(async (error)=>{ console.error(error); try { await pool.end(); } catch (_) {} process.exit(1); });'
  ].join('');
  runProcess('docker', [...dockerBase, 'exec', '-T', 'backend', 'node', '-e', script]);
}

function runBackendSmoke(name, scriptName, tempAdmin, extraEnv = {}) {
  const assignments = Object.entries({
    BASE_URL: 'http://frontend:3000',
    ADMIN_EMAIL: tempAdmin.email,
    ADMIN_PASSWORD: tempAdmin.password,
    ...extraEnv
  }).map(([key, value]) => `${key}=${JSON.stringify(String(value))}`);
  const shellCommand = `${assignments.join(' ')} node scripts/${scriptName}`;
  return dockerCommand(name, [...dockerBase, 'exec', '-T', 'backend', 'sh', '-lc', shellCommand]);
}

function withTempAdmin(name, callback) {
  const startedAt = new Date().toISOString();
  const startMs = Date.now();
  let tempAdmin = null;
  try {
    tempAdmin = createTempAdmin();
    const result = callback(tempAdmin);
    const durationMs = Date.now() - startMs;
    return {
      ...result,
      startedAt,
      durationMs
    };
  } catch (error) {
    const durationMs = Date.now() - startMs;
    return {
      name,
      kind: 'automated',
      status: 'failed',
      startedAt,
      durationMs,
      exitCode: 1,
      stdout: '',
      stderr: String(error?.stack || error?.message || error)
    };
  } finally {
    if (tempAdmin?.id) cleanupTempAdmin(tempAdmin.id);
  }
}

function automatedComposite(name, steps) {
  const failed = steps.find((step) => step.status !== 'passed');
  return {
    name,
    kind: 'automated',
    status: failed ? 'failed' : 'passed',
    steps
  };
}

function runLokiCollectorSmoke() {
  return withTempAdmin('loki_collector_smoke', (tempAdmin) => {
    const steps = [];
    steps.push(backendRebuildCheck('backend_rebuild_stdout_json', smokeEnv({
      LOG_EXPORT_BACKEND: 'stdout_json',
      LOG_EXPORT_HOST: '127.0.0.1',
      LOG_EXPORT_PORT: '12201'
    })));
    steps.push(waitForMainStackHealth('backend_ready_stdout_json'));
    steps.push(auxiliaryDockerCommand('loki_stack_up', 'loki', ['up', '-d']));
    steps.push(runBackendSmoke('loki_smoke', 'structured-log-loki-smoke.js', tempAdmin, {
      LOKI_URL: 'http://loki:3100'
    }));
    steps.push(auxiliaryDockerCommand('loki_stack_down', 'loki', ['down']));
    return automatedComposite('loki_collector_smoke', steps);
  });
}

function runGraylogCollectorSmoke() {
  const graylogPassword = randomRuntimeSecret('collectz-graylog');
  const graylogPasswordSecret = randomRuntimeSecret('collectz-graylog-secret');
  const stackEnv = graylogStackEnv(graylogPassword, graylogPasswordSecret);
  return withTempAdmin('graylog_collector_smoke', (tempAdmin) => {
    const steps = [];
    steps.push(auxiliaryDockerCommand('graylog_stack_reset', 'graylog', ['down', '-v', '--remove-orphans'], {
      env: stackEnv
    }));
    steps.push(auxiliaryDockerCommand('graylog_stack_up', 'graylog', ['up', '-d'], {
      env: stackEnv
    }));
    steps.push(waitForGraylogReady('graylog_ready', graylogPassword));
    steps.push(backendRebuildCheck('backend_rebuild_graylog_gelf', smokeEnv({
      LOG_EXPORT_BACKEND: 'gelf_udp',
      LOG_EXPORT_HOST: 'graylog',
      LOG_EXPORT_PORT: '12201'
    })));
    steps.push(waitForMainStackHealth('backend_ready_graylog_gelf'));
    steps.push(runBackendSmoke('graylog_smoke', 'structured-log-smoke.js', tempAdmin, {
      GRAYLOG_URL: 'http://graylog:9000',
      GRAYLOG_USERNAME: 'admin',
      GRAYLOG_PASSWORD: graylogPassword,
      OPENSEARCH_URL: 'http://opensearch:9200'
    }));
    steps.push(auxiliaryDockerCommand('graylog_stack_down', 'graylog', ['down'], {
      env: stackEnv
    }));
    return automatedComposite('graylog_collector_smoke', steps);
  });
}

function runSyslogCollectorSmoke() {
  return withTempAdmin('syslog_collector_smoke', (tempAdmin) => {
    const steps = [];
    steps.push(backendRebuildCheck('backend_rebuild_syslog_tcp', smokeEnv({
      LOG_EXPORT_BACKEND: 'syslog_tcp',
      LOG_EXPORT_HOST: 'syslog-collector',
      LOG_EXPORT_PORT: '1514'
    })));
    steps.push(waitForMainStackHealth('backend_ready_syslog_tcp'));
    steps.push(auxiliaryDockerCommand('syslog_stack_up', 'syslog', ['up', '-d', '--force-recreate', 'syslog-collector']));
    steps.push(runBackendSmoke('syslog_smoke', 'structured-log-syslog-smoke.js', tempAdmin));
    steps.push(auxiliaryDockerCommand('syslog_stack_down', 'syslog', ['down']));
    return automatedComposite('syslog_collector_smoke', steps);
  });
}

function runNonblockingFailureSmoke() {
  return withTempAdmin('nonblocking_export_failure_smoke', (tempAdmin) => {
    const steps = [];
    steps.push(backendRebuildCheck('backend_rebuild_unreachable_syslog', smokeEnv({
      LOG_EXPORT_BACKEND: 'syslog_tcp',
      LOG_EXPORT_HOST: '127.0.0.1',
      LOG_EXPORT_PORT: '1'
    })));
    steps.push(waitForMainStackHealth('backend_ready_unreachable_syslog'));
    steps.push(runBackendSmoke('nonblocking_smoke', 'structured-log-nonblocking-smoke.js', tempAdmin));
    return automatedComposite('nonblocking_export_failure_smoke', steps);
  });
}

function restoreBackend() {
  return backendRebuildCheck('backend_restore_graylog', restoreEnv);
}

function writeEvidence(checks) {
  const evidence = {
    generatedAt: new Date().toISOString(),
    appVersion: appMeta.version,
    scope: 'release_evidence_first',
    outputIntent: 'Local or release-shaped observability evidence artifact',
    checks,
    summary: summarize(checks)
  };
  fs.writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
  console.log(`Observability release evidence written to ${outputPath}`);
  return checks.filter((check) => check.status === 'failed');
}

function main() {
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  const checks = [assertCanonicalStackReady()];
  if (checks[0].status !== 'passed') {
    const failedChecks = writeEvidence(checks);
    console.error(`Observability release evidence failed: ${failedChecks.map((check) => check.name).join(', ')}`);
    process.exit(1);
  }

  try {
    checks.push(runCommand(
      'monitoring_persistence_rehearsal',
      'bash',
      ['ops/monitoring/verify-monitoring-persistence.sh'],
      { env: auxiliaryScriptEnv('monitoring') }
    ));
    checks.push(runCommand(
      'graylog_persistence_rehearsal',
      'bash',
      ['ops/logging/verify-graylog-persistence.sh'],
      { env: auxiliaryScriptEnv('graylog') }
    ));
    checks.push(runCommand(
      'loki_persistence_rehearsal',
      'bash',
      ['ops/logging/verify-loki-persistence.sh'],
      { env: auxiliaryScriptEnv('loki') }
    ));
    checks.push(runGraylogCollectorSmoke());
    checks.push(runLokiCollectorSmoke());
    checks.push(runSyslogCollectorSmoke());
    checks.push(runNonblockingFailureSmoke());
  } finally {
    checks.push(cleanupAuxiliaryStacks());
    checks.push(restoreBackend());
    checks.push(waitForMainStackHealth('main_stack_health'));
  }

  const failedChecks = writeEvidence(checks);
  if (failedChecks.length > 0) {
    console.error(`Observability release evidence failed: ${failedChecks.map((check) => check.name).join(', ')}`);
    process.exit(1);
  }
}

main();
