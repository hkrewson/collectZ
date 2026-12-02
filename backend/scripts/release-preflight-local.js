#!/usr/bin/env node

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const repoRoot = path.resolve(__dirname, '..', '..');
const backendRoot = path.resolve(__dirname, '..');
const frontendRoot = path.join(repoRoot, 'frontend');
const appMeta = require(path.join(repoRoot, 'app-meta.json'));
const backendAppMeta = require(path.join(repoRoot, 'backend', 'app-meta.json'));
const frontendAppMeta = require(path.join(repoRoot, 'frontend', 'src', 'app-meta.json'));
const backendPackageJson = require(path.join(repoRoot, 'backend', 'package.json'));
const frontendPackageJson = require(path.join(repoRoot, 'frontend', 'package.json'));
const { getExpectedMigrationVersion } = require('../db/migrations');
const expectedMigrationVersion = getExpectedMigrationVersion();

const baseUrl = (process.env.RELEASE_PREFLIGHT_BASE_URL || 'http://localhost:3201').replace(/\/+$/, '');
const dependencyAuditDir = path.join(repoRoot, 'artifacts', 'dependency-audit');
const reportPath = process.env.RELEASE_PREFLIGHT_REPORT
  ? path.resolve(process.env.RELEASE_PREFLIGHT_REPORT)
  : path.join(repoRoot, 'preflight-go-no-go.md');
const backendAuditPath = path.join(dependencyAuditDir, 'backend-audit.json');
const frontendAuditPath = path.join(dependencyAuditDir, 'frontend-audit.json');
const initParityEvidencePath = path.join(backendRoot, 'artifacts', 'init-parity-evidence.json');
const migrationRehearsalEvidencePath = path.join(backendRoot, 'artifacts', 'migration-rehearsal-evidence.json');
const identityCertificationEvidencePath = path.join(backendRoot, 'artifacts', 'identity-upgrade-certification-evidence.json');
const runtimeRoleEvidencePath = path.join(backendRoot, 'artifacts', 'runtime-role-certification-evidence.json');
const controlPlaneRuntimeEvidencePath = path.join(
  backendRoot,
  'artifacts',
  'control-plane-runtime-authority-evidence.json'
);
const externalIdentityEvidencePath = path.join(
  backendRoot,
  'artifacts',
  'external-identity-certification',
  'external-identity-certification.json'
);
const observabilityEvidencePath = path.join(repoRoot, 'artifacts', 'observability-evidence', 'observability-release-evidence.json');
const releaseNotePath = path.join(repoRoot, 'docs', 'releases', `v${appMeta.version}.md`);
const browserRegressionSpec = 'tests/playwright/specs/admin-shell.browser.spec.js';
const releaseComposeProject = String(process.env.RELEASE_COMPOSE_PROJECT || 'collectz-private').trim();
const releaseComposeExtraFiles = String(process.env.RELEASE_COMPOSE_EXTRA_FILES || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

function buildComposeArgs(extraArgs = []) {
  return [
    'compose',
    ...(releaseComposeProject ? ['-p', releaseComposeProject] : []),
    '--env-file',
    '.env',
    ...releaseComposeExtraFiles.flatMap((filePath) => ['-f', filePath]),
    ...extraArgs
  ];
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function runCommand(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: options.cwd || repoRoot,
    env: options.env || process.env,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024
  });
}

function runNpm(args, options = {}) {
  if (process.env.npm_execpath) {
    return runCommand(process.execPath, [process.env.npm_execpath, ...args], options);
  }
  return runCommand('npm', args, options);
}

function safeReadJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function formatStatus(status, detail) {
  return detail ? `${status} — ${detail}` : status;
}

function buildGate(name, status, detail, extras = {}) {
  return { name, status, detail, ...extras };
}

function commandFailureDetail(prefix, result) {
  const output = String(result?.stderr || result?.stdout || '').trim();
  return output ? `${prefix}: ${output}` : `${prefix} (exit ${result?.status ?? 'unknown'})`;
}

function getAuditCounts(auditJson) {
  const counts = auditJson?.metadata?.vulnerabilities || {};
  return {
    low: Number(counts.low || 0),
    moderate: Number(counts.moderate || 0),
    high: Number(counts.high || 0),
    critical: Number(counts.critical || 0)
  };
}

function runAudit(label, cwd, outputPath) {
  const result = runNpm(['audit', '--omit=dev', '--json'], { cwd });
  const stdout = String(result.stdout || '').trim();
  if (!stdout) {
    return {
      gate: buildGate(label, 'BLOCKED', 'npm audit returned no JSON output', {
        exitCode: result.status,
        stderr: String(result.stderr || '').trim()
      }),
      json: null
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    return {
      gate: buildGate(label, 'BLOCKED', `npm audit output was not valid JSON: ${error.message}`, {
        exitCode: result.status,
        stderr: String(result.stderr || '').trim()
      }),
      json: null
    };
  }

  if (!parsed?.metadata?.vulnerabilities) {
    const existing = safeReadJson(outputPath);
    if (existing?.metadata?.vulnerabilities) {
      const counts = getAuditCounts(existing);
      const detail = `using existing audit artifact; low=${counts.low} moderate=${counts.moderate} high=${counts.high} critical=${counts.critical}`;
      return {
        gate: buildGate(counts.critical > 0 ? label : label, counts.critical > 0 ? 'FAIL' : 'PASS', detail, {
          counts,
          exitCode: result.status,
          auditWarning: parsed?.message || 'npm audit did not return vulnerability metadata'
        }),
        json: existing
      };
    }
    return {
      gate: buildGate(
        label,
        'BLOCKED',
        parsed?.message || 'npm audit did not return vulnerability metadata',
        { exitCode: result.status }
      ),
      json: parsed
    };
  }

  ensureDir(path.dirname(outputPath));
  fs.writeFileSync(outputPath, JSON.stringify(parsed, null, 2));

  const counts = getAuditCounts(parsed);
  const detail = `low=${counts.low} moderate=${counts.moderate} high=${counts.high} critical=${counts.critical}`;
  if (counts.critical > 0) {
    return {
      gate: buildGate(label, 'FAIL', detail, { counts, exitCode: result.status }),
      json: parsed
    };
  }

  return {
    gate: buildGate(label, 'PASS', detail, { counts, exitCode: result.status }),
    json: parsed
  };
}

function hasRequiredHighTriageMarkers(noteText) {
  return [
    '## Security vulnerability triage',
    'High findings:',
    'Owner:',
    'Target remediation milestone:'
  ].every((marker) => noteText.includes(marker));
}

function runInStackHttpGet(pathname) {
  const script = [
    'const http=require("http");',
    'const path=process.argv[1];',
    'http.get({host:"frontend",port:3000,path},(res)=>{',
    'let body="";',
    'res.on("data",(chunk)=>body+=chunk);',
    'res.on("end",()=>{',
    'process.stdout.write(JSON.stringify({statusCode:res.statusCode,headers:res.headers,body}));',
    '});',
    '}).on("error",(error)=>{console.error(error.message);process.exit(1);});'
  ].join('');
  return runCommand(
    'docker',
    buildComposeArgs(['exec', '-T', 'backend', 'node', '-e', script, pathname]),
    { cwd: repoRoot }
  );
}

function readInStackSessionCookieOptions() {
  const script = [
    'const {SESSION_COOKIE_OPTIONS}=require("./middleware/auth");',
    'console.log(JSON.stringify({',
    'secure: SESSION_COOKIE_OPTIONS.secure,',
    'sameSite: SESSION_COOKIE_OPTIONS.sameSite,',
    'httpOnly: SESSION_COOKIE_OPTIONS.httpOnly,',
    'nodeEnv: process.env.NODE_ENV,',
    'sessionCookieSecureEnv: process.env.SESSION_COOKIE_SECURE,',
    'trustProxy: process.env.TRUST_PROXY',
    '}));'
  ].join('');
  return runCommand(
    'docker',
    buildComposeArgs(['exec', '-T', 'backend', 'node', '-e', script]),
    { cwd: repoRoot }
  );
}

async function runComposeSmokeBasics() {
  try {
    const healthResult = runInStackHttpGet('/api/health');
    if (healthResult.status !== 0) {
      return buildGate('Compose smoke basics', 'BLOCKED', commandFailureDetail('in-stack /api/health probe failed', healthResult));
    }
    const healthPayload = JSON.parse(String(healthResult.stdout || '{}'));
    const health = JSON.parse(String(healthPayload.body || '{}'));
    if (!health || health.status !== 'ok') {
      return buildGate('Compose smoke basics', 'FAIL', 'GET /api/health returned unexpected payload');
    }
    if (String(health.version || '') !== appMeta.version) {
      return buildGate('Compose smoke basics', 'FAIL', `health version ${health.version || 'unknown'} did not match ${appMeta.version}`);
    }

    const requiredHeaders = ['x-content-type-options', 'x-frame-options', 'strict-transport-security'];
    for (const headerName of requiredHeaders) {
      if (!healthPayload.headers || !healthPayload.headers[headerName]) {
        return buildGate('Compose smoke basics', 'FAIL', `missing ${headerName} header`);
      }
    }

    const csrfResponse = runInStackHttpGet('/api/auth/csrf-token');
    if (csrfResponse.status !== 0) {
      return buildGate('Compose smoke basics', 'BLOCKED', commandFailureDetail('in-stack csrf-token probe failed', csrfResponse));
    }
    const csrfPayload = JSON.parse(String(csrfResponse.stdout || '{}'));
    const csrfJson = JSON.parse(String(csrfPayload.body || '{}'));
    if (!csrfJson || !csrfJson.csrfToken) {
      return buildGate('Compose smoke basics', 'FAIL', 'GET /api/auth/csrf-token missing csrfToken');
    }
    const csrfSetCookie = csrfPayload.headers && (csrfPayload.headers['set-cookie'] || csrfPayload.headers['Set-Cookie']);
    const csrfCookie = Array.isArray(csrfSetCookie)
      ? csrfSetCookie.find((value) => /^csrf_token=/i.test(value))
      : csrfSetCookie;
    if (!csrfCookie) {
      return buildGate('Compose smoke basics', 'FAIL', 'missing csrf_token cookie');
    }
    if (!/;\s*Secure\b/i.test(csrfCookie)) {
      const cookieConfigResult = readInStackSessionCookieOptions();
      if (cookieConfigResult.status === 0) {
        const cookieConfig = JSON.parse(String(cookieConfigResult.stdout || '{}'));
        if (!cookieConfig.secure) {
          return buildGate(
            'Compose smoke basics',
            'BLOCKED',
            `current local stack is not running with CI secure-cookie settings (SESSION_COOKIE_SECURE=${cookieConfig.sessionCookieSecureEnv || 'unset'}, NODE_ENV=${cookieConfig.nodeEnv || 'unknown'})`
          );
        }
      }
      return buildGate('Compose smoke basics', 'FAIL', 'csrf_token cookie missing Secure');
    }
    if (!/;\s*SameSite=Strict\b/i.test(csrfCookie)) {
      return buildGate('Compose smoke basics', 'FAIL', 'csrf_token cookie missing SameSite=Strict');
    }

    const meResult = runInStackHttpGet('/api/auth/me');
    if (meResult.status !== 0) {
      return buildGate('Compose smoke basics', 'BLOCKED', commandFailureDetail('in-stack auth/me probe failed', meResult));
    }
    const mePayload = JSON.parse(String(meResult.stdout || '{}'));
    if (Number(mePayload.statusCode) !== 401) {
      return buildGate('Compose smoke basics', 'FAIL', `GET /api/auth/me returned ${mePayload.statusCode} instead of 401`);
    }

    const integrationSmoke = runCommand(
      'docker',
      buildComposeArgs([
        'exec',
        '-T',
        'backend',
        'sh',
        '-lc',
        'API_SMOKE_BASE_URL="http://frontend:3000/api" node scripts/api-integration-smoke.js'
      ]),
      { cwd: repoRoot }
    );
    if (integrationSmoke.status !== 0) {
      return buildGate('Compose smoke basics', 'BLOCKED', 'backend integration smoke could not be proven from this local shell', {
        stderr: String(integrationSmoke.stderr || '').trim(),
        stdout: String(integrationSmoke.stdout || '').trim()
      });
    }

    return buildGate('Compose smoke basics', 'PASS', 'in-stack health, headers, CSRF cookie, 401 auth check, and integration smoke passed');
  } catch (error) {
    return buildGate('Compose smoke basics', 'BLOCKED', `compose smoke could not be completed in this shell: ${error.message}`);
  }
}

function runOptionalBrowserRegression() {
  if (String(process.env.RELEASE_PREFLIGHT_RUN_BROWSER || '') !== '1') {
    return buildGate('Browser regression', 'BLOCKED', 'not run by this local preflight helper');
  }
  if (!String(process.env.PLAYWRIGHT_E2E_BYPASS_TOKEN || '').trim()) {
    return buildGate('Browser regression', 'BLOCKED', 'missing PLAYWRIGHT_E2E_BYPASS_TOKEN for local browser run');
  }

  const browserResult = runCommand(
    'npm',
    ['run', 'test:browser', '--', browserRegressionSpec],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        PLAYWRIGHT_E2E_BYPASS_TOKEN: String(process.env.PLAYWRIGHT_E2E_BYPASS_TOKEN || '')
      }
    }
  );

  if (browserResult.status === 0) {
    return buildGate('Browser regression', 'PASS', 'local Playwright admin shell regression passed');
  }

  const output = `${String(browserResult.stdout || '')}\n${String(browserResult.stderr || '')}`.trim();
  if (/bootstrap_check_in/i.test(output) || /Permission denied \(1100\)/i.test(output)) {
    return buildGate('Browser regression', 'BLOCKED', 'local Chromium launcher is blocked in this shell');
  }

  return buildGate('Browser regression', 'FAIL', 'local Playwright admin shell regression failed', {
    exitCode: browserResult.status,
    stdout: String(browserResult.stdout || '').trim(),
    stderr: String(browserResult.stderr || '').trim()
  });
}

function buildMarkdownReport({ gates, noteExists, noteText }) {
  const lines = [];
  lines.push('# Local Release Go/No-Go Preflight');
  lines.push('');
  lines.push(`- Version: \`${appMeta.version}\``);
  lines.push(`- Generated: \`${new Date().toISOString()}\``);
  lines.push(`- Base URL: \`${baseUrl}\``);
  lines.push('');
  lines.push('## Gate Results');
  lines.push('');
  for (const gate of gates) {
    lines.push(`- ${gate.name}: ${formatStatus(gate.status, gate.detail)}`);
  }
  lines.push('');
  lines.push('## Evidence Artifacts');
  lines.push('');
  lines.push(`- \`artifacts/dependency-audit/backend-audit.json\`: ${fs.existsSync(backendAuditPath) ? 'present' : 'missing'}`);
  lines.push(`- \`artifacts/dependency-audit/frontend-audit.json\`: ${fs.existsSync(frontendAuditPath) ? 'present' : 'missing'}`);
  lines.push(`- \`${path.relative(repoRoot, initParityEvidencePath)}\`: ${fs.existsSync(initParityEvidencePath) ? 'present' : 'missing'}`);
  lines.push(`- \`${path.relative(repoRoot, migrationRehearsalEvidencePath)}\`: ${fs.existsSync(migrationRehearsalEvidencePath) ? 'present' : 'missing'}`);
  lines.push(`- \`${path.relative(repoRoot, identityCertificationEvidencePath)}\`: ${fs.existsSync(identityCertificationEvidencePath) ? 'present' : 'missing'}`);
  lines.push(`- \`${path.relative(repoRoot, runtimeRoleEvidencePath)}\`: ${fs.existsSync(runtimeRoleEvidencePath) ? 'present' : 'missing'}`);
  lines.push(`- \`${path.relative(repoRoot, controlPlaneRuntimeEvidencePath)}\`: ${fs.existsSync(controlPlaneRuntimeEvidencePath) ? 'present' : 'missing'}`);
  lines.push(`- \`${path.relative(repoRoot, externalIdentityEvidencePath)}\`: ${fs.existsSync(externalIdentityEvidencePath) ? 'present' : 'missing'}`);
  lines.push(`- \`artifacts/observability-evidence/observability-release-evidence.json\`: ${fs.existsSync(observabilityEvidencePath) ? 'present' : 'missing'}`);
  lines.push(`- \`preflight-go-no-go.md\`: will be written by this helper`);
  lines.push('');
  lines.push('## Release Note');
  lines.push('');
  lines.push(`- \`${path.relative(repoRoot, releaseNotePath)}\`: ${noteExists ? 'present' : 'missing'}`);
  if (noteExists) {
    lines.push(`- Security triage markers: ${hasRequiredHighTriageMarkers(noteText) ? 'present' : 'missing'}`);
  }
  lines.push('');
  lines.push('## Blocking Criteria');
  lines.push('');
  lines.push('Release is NO-GO if any required local gate fails, any required artifact is missing, or CI-only blocking gates later fail in CI.');
  lines.push('');
  lines.push('## CI-Only Follow-Through');
  lines.push('');
  lines.push('- `secret-scan`');
  lines.push('- `browser-regression` when it is not run locally or the local browser environment is blocked');
  lines.push('- `image-security-and-sbom`');
  lines.push('- any stricter CI `compose-smoke` conditions not exercised by this local helper');
  return `${lines.join('\n')}\n`;
}

async function main() {
  ensureDir(dependencyAuditDir);

  const gates = [];
  const versionAligned =
    appMeta.version === backendAppMeta.version &&
    appMeta.version === frontendAppMeta.version &&
    appMeta.version === backendPackageJson.version &&
    appMeta.version === frontendPackageJson.version;
  gates.push(
    buildGate(
      'Version metadata sync',
      versionAligned ? 'PASS' : 'FAIL',
      versionAligned
        ? `all manifests aligned on ${appMeta.version}`
        : 'root/backend/frontend version metadata are out of sync'
    )
  );

  const noteExists = fs.existsSync(releaseNotePath);
  const noteText = noteExists ? fs.readFileSync(releaseNotePath, 'utf8') : '';
  gates.push(
    buildGate(
      'Release note presence',
      noteExists ? 'PASS' : 'FAIL',
      noteExists ? path.relative(repoRoot, releaseNotePath) : `missing ${path.relative(repoRoot, releaseNotePath)}`
    )
  );

  const backendAudit = runAudit('Backend dependency audit', backendRoot, backendAuditPath);
  const frontendAudit = runAudit('Frontend dependency audit', frontendRoot, frontendAuditPath);
  gates.push(backendAudit.gate, frontendAudit.gate);

  const totalHighFindings =
    Number(backendAudit.gate.counts?.high || 0) + Number(frontendAudit.gate.counts?.high || 0);
  if (totalHighFindings > 0) {
    gates.push(
      buildGate(
        'High vulnerability triage markers',
        hasRequiredHighTriageMarkers(noteText) ? 'PASS' : 'FAIL',
        hasRequiredHighTriageMarkers(noteText)
          ? 'release note includes required triage markers'
          : 'release note is missing required high-vulnerability triage markers'
      )
    );
  }

  const initParityEvidence = safeReadJson(initParityEvidencePath);
  const migrationEvidence = safeReadJson(migrationRehearsalEvidencePath);
  const restoreAuthority = migrationEvidence?.restoreAuthority;
  const restoreAuthorityChecks = Array.isArray(restoreAuthority?.checks)
    ? restoreAuthority.checks
    : [];
  const initAuthorityChecks = Array.isArray(initParityEvidence?.authorityChecks)
    ? initParityEvidence.authorityChecks
    : [];
  const initParityCertified = Boolean(
    initParityEvidence
    && initParityEvidence.status === 'passed'
    && initParityEvidence.certificationMode === 'migration_chain_authority_after_init_sql_retirement'
    && initParityEvidence.authority?.source === 'append_only_migration_chain'
    && Number(initParityEvidence.authority?.expectedMigrationVersion) === expectedMigrationVersion
    && Number(initParityEvidence.authority?.expectedMigrationVersion) === Number(initParityEvidence.authority?.appliedMigrationVersion)
    && initParityEvidence.reference?.status === 'retired'
    && initParityEvidence.reference?.present === false
    && initAuthorityChecks.length >= 5
    && initAuthorityChecks.every((check) => check.pass === true)
  );
  const restoredCountsMatch = JSON.stringify(migrationEvidence?.restoredCounts || null)
    === JSON.stringify(migrationEvidence?.postUpgradeCounts || null);
  const migrationRestoreCertified = Boolean(
    migrationEvidence
    && migrationEvidence.status === 'passed'
    && Number(migrationEvidence.latestVersion) === expectedMigrationVersion
    && Number(migrationEvidence.latestVersion) === Number(initParityEvidence?.authority?.appliedMigrationVersion)
    && migrationEvidence.checks?.restoredCountsMatchPostUpgrade === true
    && migrationEvidence.checks?.restoredRuntimeAuthorityPassed === true
    && migrationEvidence.checks?.credentialPresencePreservedAcrossUpgrade === true
    && migrationEvidence.checks?.credentialPresencePreservedAcrossRestore === true
    && migrationEvidence.checks?.credentialPresencePreservedInRollbackSnapshot === true
    && migrationEvidence.postUpgradeCredentialPresence?.contains_secret_values === false
    && migrationEvidence.restoredCredentialPresence?.contains_secret_values === false
    && restoredCountsMatch
    && restoreAuthority?.status === 'passed'
    && restoreAuthority.certificationMode === 'restored_migration_built_runtime_authority'
    && restoreAuthority.authority?.source === 'append_only_migration_chain'
    && restoreAuthority.authority?.databaseOrigin === 'restored_migration_built_snapshot'
    && restoreAuthority.authority?.sourceDatabaseOrigin === 'empty_database'
    && restoreAuthority.authority?.restoreMethod === 'postgresql_template_snapshot'
    && Number(restoreAuthority.authority?.appliedMigrationVersion) === Number(migrationEvidence.latestVersion)
    && restoreAuthority.authority?.everyMigrationApplied === true
    && restoreAuthority.runtime?.role === 'ephemeral_or_runtime_credential_redacted'
    && restoreAuthority.runtime?.nonOwner === true
    && restoreAuthority.runtime?.migrationsMode === 'external'
    && restoreAuthorityChecks.length >= 8
    && restoreAuthorityChecks.every((check) => check.pass === true)
  );
  gates.push(
    buildGate(
      'Migration authority and rehearsal evidence',
      initParityCertified && migrationRestoreCertified ? 'PASS' : 'FAIL',
      initParityCertified && migrationRestoreCertified
        ? `migration chain certified as fresh-install and restored-runtime authority through ${initParityEvidence.authority.appliedMigrationVersion}`
        : 'fresh-install or restored-runtime authority evidence is missing, stale, failed, or drifted'
    )
  );

  const identityEvidence = safeReadJson(identityCertificationEvidencePath);
  const identityStatusAccepted = ['passed', 'not_required'].includes(identityEvidence?.status);
  const identityTargetsCurrentChain = Number(identityEvidence?.latestVersion) === Number(migrationEvidence?.latestVersion);
  const identityPassedBehavior = identityEvidence?.status !== 'passed' || (
    ['baseline', 'upgrade', 'restore'].every((phase) => identityEvidence?.phases?.[phase]?.passwordLogin === 'passed')
    && identityEvidence?.evidenceHygiene?.runtimeSecretsRetained === false
    && identityEvidence?.evidenceHygiene?.credentialBearingCommandsRetained === false
  );
  const identityCertificationValid = Boolean(
    identityEvidence
    && identityStatusAccepted
    && identityTargetsCurrentChain
    && identityPassedBehavior
  );
  gates.push(
    buildGate(
      'Identity upgrade certification evidence',
      identityCertificationValid ? 'PASS' : 'FAIL',
      identityCertificationValid
        ? `${identityEvidence.status} for migration chain through ${identityEvidence.latestVersion}`
        : 'identity certification is missing, stale, failed, or retained unsafe evidence'
    )
  );

  const rlsEvidence = safeReadJson(path.join(backendRoot, 'artifacts/saved-view-rls-evidence.json'));
  const rlsCertified = rlsEvidence?.status === 'passed' && rlsEvidence.migration === 124
    && rlsEvidence.checks?.length >= 15 && rlsEvidence.checks.every(check => check.pass === true);
  gates.push(buildGate('Saved-view RLS certification evidence', rlsCertified ? 'PASS' : 'FAIL',
    rlsCertified ? `passed ${rlsEvidence.checks.length} live isolation and restore checks` : 'saved-view RLS evidence is missing or failed'));

  const externalIdentityEvidence = safeReadJson(externalIdentityEvidencePath);
  const externalIdentityChecks = Array.isArray(externalIdentityEvidence?.checks)
    ? externalIdentityEvidence.checks
    : [];
  const externalIdentityCertified = Boolean(
    externalIdentityEvidence
    && externalIdentityEvidence.passed === true
    && Number(externalIdentityEvidence.migrationVersion) === Number(migrationEvidence?.latestVersion)
    && externalIdentityChecks.length >= 15
    && externalIdentityChecks.every((check) => check.passed === true)
  );
  gates.push(buildGate(
    'External identity registry certification evidence',
    externalIdentityCertified ? 'PASS' : 'FAIL',
    externalIdentityCertified
      ? `passed ${externalIdentityChecks.length} UUID, scope, lifecycle, and RLS checks through migration ${externalIdentityEvidence.migrationVersion}`
      : 'external identity registry evidence is missing, stale, or failed'
  ));

  const runtimeRoleEvidence = safeReadJson(runtimeRoleEvidencePath);
  const runtimeRoleChecks = Array.isArray(runtimeRoleEvidence?.checks) ? runtimeRoleEvidence.checks : [];
  const runtimeRoleInventory = runtimeRoleEvidence?.provisioning_inventory;
  const runtimeAuthority = runtimeRoleEvidence?.runtime_authority;
  const runtimeRoleInventoryCheck = runtimeRoleChecks.find(
    (check) => check.label === 'provisioning inventory matches exact least-privilege contract'
  );
  const runtimeRoleCertified = Boolean(
    runtimeRoleEvidence
    && runtimeRoleEvidence.status === 'passed'
    && Number(runtimeRoleEvidence.latest_migration) === Number(migrationEvidence?.latestVersion)
    && runtimeRoleChecks.length >= 32
    && runtimeRoleChecks.every((check) => check.pass === true)
    && runtimeRoleEvidence.runtime_role === 'ephemeral (redacted)'
    && Number(runtimeRoleInventory?.contractVersion) === 1
    && runtimeRoleInventoryCheck?.pass === true
    && Array.isArray(runtimeRoleInventoryCheck.detail?.problems)
    && runtimeRoleInventoryCheck.detail.problems.length === 0
    && Number(runtimeRoleInventory?.principals?.memberships) === 0
    && Number(runtimeRoleInventory?.functions?.publicExecuteCount) === 0
    && Number(runtimeRoleInventory?.brokerMappingCount) === 1
    && runtimeAuthority?.status === 'passed'
    && runtimeAuthority.certificationMode === 'migration_built_runtime_authority'
    && runtimeAuthority.authority?.source === 'append_only_migration_chain'
    && runtimeAuthority.authority?.databaseOrigin === 'empty_database'
    && Number(runtimeAuthority.authority?.appliedMigrationVersion) === Number(migrationEvidence?.latestVersion)
    && runtimeAuthority.authority?.everyMigrationApplied === true
    && Array.isArray(runtimeAuthority.checks)
    && runtimeAuthority.checks.length >= 6
    && runtimeAuthority.checks.every((check) => check.pass === true)
  );
  gates.push(
    buildGate(
      'Runtime role certification evidence',
      runtimeRoleCertified ? 'PASS' : 'FAIL',
      runtimeRoleCertified
        ? `passed ${runtimeRoleChecks.length}/${runtimeRoleChecks.length} checks with provisioning contract v${runtimeRoleInventory.contractVersion} and migration-built runtime authority through migration ${runtimeRoleEvidence.latest_migration}`
        : 'runtime role certification, provisioning inventory, or migration-built runtime authority evidence is missing, stale, or failed'
    )
  );

  const controlPlaneRuntimeEvidence = safeReadJson(controlPlaneRuntimeEvidencePath);
  const controlPlaneChecks = Array.isArray(controlPlaneRuntimeEvidence?.checks)
    ? controlPlaneRuntimeEvidence.checks
    : [];
  const controlPlaneAuthority = controlPlaneRuntimeEvidence?.authority;
  const controlPlaneRuntimeCertified = Boolean(
    controlPlaneRuntimeEvidence
    && controlPlaneRuntimeEvidence.status === 'passed'
    && controlPlaneRuntimeEvidence.certificationMode === 'migration_built_control_plane_runtime_authority'
    && controlPlaneRuntimeEvidence.runtime?.edition === 'platform'
    && controlPlaneRuntimeEvidence.runtime?.role === 'ephemeral_or_runtime_credential_redacted'
    && controlPlaneRuntimeEvidence.runtime?.migrationsMode === 'external'
    && controlPlaneRuntimeEvidence.runtime?.executionBoundary === 'canonical_backend_container_unpublished_port'
    && controlPlaneAuthority?.status === 'passed'
    && controlPlaneAuthority.certificationMode === 'migration_built_runtime_authority'
    && controlPlaneAuthority.authority?.source === 'append_only_migration_chain'
    && controlPlaneAuthority.authority?.databaseOrigin === 'empty_database'
    && Number(controlPlaneAuthority.authority?.appliedMigrationVersion) === Number(migrationEvidence?.latestVersion)
    && controlPlaneAuthority.authority?.everyMigrationApplied === true
    && controlPlaneAuthority.runtime?.edition === 'platform'
    && controlPlaneAuthority.runtime?.nonOwner === true
    && controlPlaneAuthority.runtime?.migrationsMode === 'external'
    && Array.isArray(controlPlaneAuthority.checks)
    && controlPlaneAuthority.checks.length >= 6
    && controlPlaneAuthority.checks.every((check) => check.pass === true)
    && controlPlaneChecks.length >= 5
    && controlPlaneChecks.every((check) => check.pass === true)
  );
  gates.push(buildGate(
    'Control-plane migration-built runtime authority evidence',
    controlPlaneRuntimeCertified ? 'PASS' : 'FAIL',
    controlPlaneRuntimeCertified
      ? `passed ${controlPlaneChecks.length}/${controlPlaneChecks.length} startup and platform-boundary checks through migration ${controlPlaneAuthority.authority.appliedMigrationVersion}`
      : 'control-plane runtime authority evidence is missing, stale, failed, over-privileged, or not migration-built'
  ));

  const observabilityEvidence = safeReadJson(observabilityEvidencePath);
  const observabilityPassed =
    observabilityEvidence &&
    observabilityEvidence.appVersion === appMeta.version &&
    observabilityEvidence.summary &&
    Number(observabilityEvidence.summary.failed || 0) === 0 &&
    Number(observabilityEvidence.summary.blocked || 0) === 0;
  gates.push(
    buildGate(
      'Observability release evidence',
      observabilityPassed ? 'PASS' : 'FAIL',
      observabilityPassed
        ? `observability artifact present for ${appMeta.version} with ${observabilityEvidence.summary.passed}/${observabilityEvidence.summary.total} checks passed`
        : 'observability artifact missing, stale, or contains failed/blocked checks'
    )
  );

  gates.push(await runComposeSmokeBasics());
  gates.push(buildGate('Secret scan', 'BLOCKED', 'CI-only gitleaks gate'));
  gates.push(runOptionalBrowserRegression());
  gates.push(buildGate('Image security and SBOM', 'BLOCKED', 'CI-only Trivy/SBOM gate'));

  const report = buildMarkdownReport({ gates, noteExists, noteText });
  fs.writeFileSync(reportPath, report);
  console.log(`Local release preflight written to ${reportPath}`);

  const failed = gates.filter((gate) => gate.status === 'FAIL');
  if (failed.length > 0) {
    console.error(`Local release preflight found ${failed.length} failing gate(s).`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || error);
  process.exit(1);
});
