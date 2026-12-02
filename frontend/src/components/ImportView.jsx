import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FixedPageShell } from './app/AppPrimitives';
import { COLLECTZ_CSV_TEMPLATES, FILE_IMPORT_PRESETS, collectzCsvTemplateById, fileImportPresetById } from './fileImportPresets';
import ImportWorkspaceHeader from './ImportWorkspaceHeader';
import StagedImportReviewWorkspace from './StagedImportReviewWorkspace';
import {
  buildConnectedSourcesCatalog,
  buildImportSourceHealth,
  importJobOutcomes,
  mergeImportJobs,
  summarizeImportJobs
} from './importHealth';

function importJobStatusLabel(job) {
  const status = String(job?.status || 'unknown');
  if (status !== 'succeeded') return status;
  if (Number(job?.progress?.errorCount || job?.summary?.errorCount || 0) > 0 || job?.summary?.completedWithErrors) {
    return 'completed with errors';
  }
  if (Number(job?.progress?.skipped || 0) > 0 || job?.summary?.completedWithSkips) {
    return 'completed with skips';
  }
  return 'succeeded';
}

function formatEvidenceTime(value) {
  if (!value) return 'No activity recorded';
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return 'Evidence time unavailable';
  return parsed.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function stagedBatchPath(batchId, options = {}) {
  const params = new URLSearchParams();
  if (options.page) params.set('page', String(options.page));
  if (options.pageSize) params.set('pageSize', String(options.pageSize));
  if (options.filter && options.filter !== 'all') params.set('filter', options.filter);
  if (options.query) params.set('q', options.query);
  const query = params.toString();
  return `/media/import-staging/${batchId}${query ? `?${query}` : ''}`;
}

function stagedRowIsReady(row) {
  return Boolean(
    row?.included && row?.status === 'valid' && row?.selectedCandidateKey && !row?.matchStale && row?.applyStatus !== 'applied'
  );
}

export default function ImportView({
  apiCall,
  onToast,
  onImported,
  canImportPlex,
  onQueueJob,
  importJobs = [],
  apiUrl,
  Icons,
  Spinner,
  activeLibrary = null,
  section = 'overview',
  onNavigate,
  canManageIntegrations = false,
  canManageContent = true
}) {
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState('');
  const [auditRows, setAuditRows] = useState([]);
  const [auditName, setAuditName] = useState('');
  const [bookOrbitConnections, setBookOrbitConnections] = useState([]);
  const [bookOrbitConnectionId, setBookOrbitConnectionId] = useState('');
  const [bookOrbitLoading, setBookOrbitLoading] = useState(() => Boolean(activeLibrary?.space_id));
  const [durableJobs, setDurableJobs] = useState([]);
  const [dashboardProviders, setDashboardProviders] = useState([]);
  const [workspaceIntegrations, setWorkspaceIntegrations] = useState(null);
  const [captureCounts, setCaptureCounts] = useState(null);
  const [activeBatchCount, setActiveBatchCount] = useState(0);
  const [healthLoading, setHealthLoading] = useState(() => Boolean(activeLibrary?.id) && ['overview', 'sources'].includes(section));
  const [healthReadbackErrors, setHealthReadbackErrors] = useState([]);
  const [healthRefreshVersion, setHealthRefreshVersion] = useState(0);
  const [filePresetId, setFilePresetId] = useState('collectz');
  const [collectzTemplateId, setCollectzTemplateId] = useState('mixed');
  const [stagedBatches, setStagedBatches] = useState([]);
  const [activeStagedBatch, setActiveStagedBatch] = useState(null);
  const [stagingLoading, setStagingLoading] = useState(false);
  const [activeStagedRowId, setActiveStagedRowId] = useState(null);
  const [stagedRowDraft, setStagedRowDraft] = useState(null);
  const [stagedRowReviewOpen, setStagedRowReviewOpen] = useState(false);
  const [mappingDraft, setMappingDraft] = useState({});
  const fileInputRef = useRef(null);
  const completedJobIdsRef = useRef(new Set());

  const adoptStagedBatch = useCallback(
    (batch) => {
      setActiveStagedBatch(batch || null);
      setMappingDraft(batch?.mapping || {});
      const rows = batch?.rows || [];
      const selected = rows.find((row) => row.id === activeStagedRowId) || null;
      setActiveStagedRowId(selected?.id || null);
      setStagedRowDraft(selected);
      setStagedRowReviewOpen(false);
    },
    [activeStagedRowId]
  );

  const loadStagedRows = useCallback(
    async (batchId, options = {}) => {
      if (!batchId) return;
      try {
        const response = await apiCall('get', stagedBatchPath(batchId, options));
        const batch = response?.batch || null;
        if (!batch) return;
        setActiveStagedBatch((latest) => (latest?.id === batch.id ? batch : latest));
        setMappingDraft(batch.mapping || {});
        setStagedRowDraft((draft) => (draft ? batch.rows?.find((row) => row.id === draft.id) || draft : null));
      } catch (error) {
        const message = error?.response?.data?.error || 'Could not load staged rows';
        setResult(message);
        onToast(message, 'error');
      }
    },
    [apiCall, onToast]
  );

  const downloadAudit = () => {
    if (!auditRows.length) return;
    const esc = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const lines = [
      [
        'row',
        'media_type',
        'status',
        'audit_outcome',
        'classification_detail',
        'title',
        'detail',
        'match_mode',
        'matched_by',
        'enrichment_status',
        'lookup_path',
        'lookup_status',
        'confidence_score',
        'diagnostic_flagged',
        'provider_item_id',
        'current_media_type',
        'proposed_media_type',
        'transition_reason',
        'dropped_fields',
        'review_reasons',
        'isbn',
        'ean_upc',
        'asin'
      ]
        .map(esc)
        .join(','),
      ...auditRows.map((r) =>
        [
          r.row,
          r.media_type || '',
          r.status,
          r.audit_outcome || '',
          r.classification_detail || '',
          r.title,
          r.detail,
          r.match_mode || '',
          r.matched_by || '',
          r.enrichment_status || '',
          r.lookup_path || '',
          r.lookup_status || '',
          r.confidence_score ?? '',
          r.diagnostic_flagged ?? '',
          r.provider_item_id || '',
          r.current_media_type || r.provider_type_transition?.from || '',
          r.proposed_media_type || r.provider_type_transition?.to || '',
          r.transition_reason || r.provider_type_transition?.reason || '',
          Array.isArray(r.dropped_fields) ? r.dropped_fields.join('; ') : '',
          Array.isArray(r.review_reasons) ? r.review_reasons.join('; ') : '',
          r.isbn || '',
          r.ean_upc || '',
          r.asin || ''
        ]
          .map(esc)
          .join(',')
      )
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    a.download = `collectz-import-audit-${auditName || 'report'}-${stamp}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const runPlexImport = async () => {
    if (!canImportPlex) return;
    setBusy('plex');
    setResult('');
    setAuditRows([]);
    setAuditName('');
    try {
      const res = await apiCall('post', '/media/import-plex?async=true', {});
      const jobId = res?.job?.id;
      if (!jobId) throw new Error('Missing import job id');
      onQueueJob?.({
        id: jobId,
        provider: 'plex',
        status: res?.job?.status || 'queued',
        progress: res?.job?.progress || null,
        created_at: res?.job?.created_at || new Date().toISOString(),
        updated_at: res?.job?.updated_at || res?.job?.created_at || new Date().toISOString()
      });
      setResult(`Plex import queued (job #${jobId})`);
      onToast('Plex import started');
    } catch (err) {
      const msg = err.response?.data?.error || 'Plex import failed';
      setResult(msg);
      onToast(msg, 'error');
    } finally {
      setBusy('');
    }
  };

  const runBookOrbitImport = async () => {
    if (!bookOrbitConnectionId) return;
    setBusy('bookorbit');
    setResult('');
    setAuditRows([]);
    setAuditName('');
    try {
      const response = await apiCall('post', '/media/import-bookorbit?async=true', {
        connectionId: bookOrbitConnectionId
      });
      const jobId = response?.job?.id;
      if (!jobId) throw new Error('Missing import job id');
      onQueueJob?.({
        id: jobId,
        provider: 'bookorbit',
        status: response?.job?.status || 'queued',
        progress: response?.job?.progress || null,
        created_at: response?.job?.created_at || new Date().toISOString(),
        updated_at: response?.job?.updated_at || response?.job?.created_at || new Date().toISOString()
      });
      setResult(`BookOrbit import queued (job #${jobId})`);
      onToast('BookOrbit import started');
    } catch (error) {
      const message = error?.response?.data?.error || 'BookOrbit import failed';
      setResult(message);
      onToast(message, 'error');
    } finally {
      setBusy('');
    }
  };

  const runConnectedSourceImport = async ({ id, label, endpoint }) => {
    if (!canManageIntegrations) return;
    setBusy(id);
    setResult('');
    setAuditRows([]);
    setAuditName('');
    try {
      const response = await apiCall('post', endpoint, {});
      const jobId = response?.job?.id;
      if (!jobId) throw new Error('Missing import job id');
      onQueueJob?.({
        id: jobId,
        provider: id,
        status: response?.job?.status || 'queued',
        progress: response?.job?.progress || null,
        created_at: response?.job?.created_at || new Date().toISOString(),
        updated_at: response?.job?.updated_at || response?.job?.created_at || new Date().toISOString()
      });
      setResult(`${label} import queued (job #${jobId})`);
      onToast(`${label} import started`);
    } catch (error) {
      const message = error?.response?.data?.error || `${label} import failed`;
      setResult(message);
      onToast(message, 'error');
    } finally {
      setBusy('');
    }
  };

  const runKavitaImport = () => runConnectedSourceImport({ id: 'kavita', label: 'Kavita', endpoint: '/media/import-kavita?async=true' });

  const runMetronImport = () => runConnectedSourceImport({ id: 'metron', label: 'Metron', endpoint: '/media/import-comics?async=true' });

  const runCsvImport = async (file, preset) => {
    if (!file) return;
    const selectedPreset = preset || fileImportPresetById(filePresetId);
    setBusy('staging');
    setResult('');
    setAuditRows([]);
    setAuditName('');
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('preset', selectedPreset.id);
      const res = await apiCall('post', '/media/import-staging', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      if (!res?.batch?.id) throw new Error('Missing staged import receipt');
      adoptStagedBatch(res.batch);
      setStagedBatches((current) => [res.batch, ...current.filter((batch) => batch.id !== res.batch.id)]);
      setResult(`${selectedPreset.label} staged for review. No library records were changed.`);
      onToast(`${selectedPreset.label} staged for review`);
    } catch (err) {
      const msg = err.response?.data?.error || `${selectedPreset.label} import failed`;
      setResult(msg);
      onToast(msg, 'error');
    } finally {
      setBusy('');
    }
  };

  const cancelStagedImport = async (batchId) => {
    setBusy('cancel-staging');
    try {
      const response = await apiCall('delete', `/media/import-staging/${batchId}`);
      adoptStagedBatch(response?.batch || null);
      setStagedBatches((current) => current.map((batch) => (batch.id === batchId ? response.batch : batch)));
      setResult('Remaining staged rows were removed. Apply history and previously created or linked library records were preserved.');
      onToast('Staged import cancelled');
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not cancel staged import';
      setResult(message);
      onToast(message, 'error');
    } finally {
      setBusy('');
    }
  };

  const replaceStagedRow = (row) => {
    setActiveStagedBatch((batch) => {
      const previous = (batch?.rows || []).find((entry) => entry.id === row.id);
      const rows = (batch?.rows || []).map((entry) => (entry.id === row.id ? row : entry));
      const includedDelta = Number(Boolean(row.included)) - Number(Boolean(previous?.included));
      const readyDelta = Number(stagedRowIsReady(row)) - Number(stagedRowIsReady(previous));
      return {
        ...batch,
        rows,
        includedRowCount: Math.max(0, Number(batch?.includedRowCount || 0) + includedDelta),
        readyRowCount: Math.max(0, Number(batch?.readyRowCount || 0) + readyDelta),
        unresolvedRowCount: rows.filter((entry) => entry.included && !entry.selectedCandidateKey).length,
        staleRowCount: rows.filter((entry) => entry.matchStale).length
      };
    });
    setStagedRowDraft(row);
  };

  const openStagedRow = async (row) => {
    if (!activeStagedBatch?.id || !row?.id) return;
    setActiveStagedRowId(row.id);
    setStagedRowDraft(row);
    setStagedRowReviewOpen(true);
    setBusy(`staged-row-load:${row.id}`);
    try {
      const response = await apiCall('get', `/media/import-staging/${activeStagedBatch.id}/rows/${row.id}`);
      if (response?.row) replaceStagedRow(response.row);
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not load current library matches';
      setResult(message);
      onToast(message, 'error');
    } finally {
      setBusy('');
    }
  };

  const saveStagedRow = async (row, changes = {}) => {
    if (!activeStagedBatch?.id || !row?.id) return;
    setBusy(`staged-row:${row.id}`);
    try {
      const response = await apiCall('patch', `/media/import-staging/${activeStagedBatch.id}/rows/${row.id}`, {
        expectedRowRevision: row.rowRevision,
        expectedMappingRevision: activeStagedBatch.mappingRevision,
        proposed: changes.proposed || row.proposed,
        included: changes.included ?? row.included,
        selectedCandidateKey: changes.selectedCandidateKey === undefined ? row.selectedCandidateKey : changes.selectedCandidateKey
      });
      replaceStagedRow(response.row);
      onToast('Staged row review saved');
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not save staged row review';
      onToast(message, 'error');
      setResult(message);
    } finally {
      setBusy('');
    }
  };

  const previewStagedRowEnrichment = async (row) => {
    if (!activeStagedBatch?.id || !row?.id) return null;
    setBusy(`staged-row-enrichment:${row.id}`);
    try {
      const response = await apiCall('post', `/media/import-staging/${activeStagedBatch.id}/rows/${row.id}/enrichment-preview`, {
        expectedRowRevision: row.rowRevision,
        expectedMappingRevision: activeStagedBatch.mappingRevision,
        proposed: row.proposed
      });
      return response?.preview || null;
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not load provider suggestions';
      onToast(message, 'error');
      throw error;
    } finally {
      setBusy('');
    }
  };

  const saveStagingMapping = async () => {
    if (!activeStagedBatch?.id) return;
    setBusy('staging-mapping');
    try {
      const response = await apiCall('patch', `/media/import-staging/${activeStagedBatch.id}/mapping`, {
        expectedMappingRevision: activeStagedBatch.mappingRevision,
        mapping: mappingDraft
      });
      adoptStagedBatch(response.batch);
      onToast('Column mapping updated');
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not update column mapping';
      onToast(message, 'error');
      setResult(message);
    } finally {
      setBusy('');
    }
  };

  const refreshStagedMatches = async () => {
    if (!activeStagedBatch?.id) return;
    setBusy('staging-matches');
    try {
      const response = await apiCall('post', `/media/import-staging/${activeStagedBatch.id}/refresh-matches`, {});
      adoptStagedBatch(response.batch);
      onToast('Matching evidence refreshed');
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not refresh matching evidence';
      onToast(message, 'error');
      setResult(message);
    } finally {
      setBusy('');
    }
  };

  const applyStagedRows = async ({ failedOnly = false } = {}) => {
    if (!activeStagedBatch?.id) return;
    const rows = (activeStagedBatch.rows || []).filter(
      (row) =>
        row.included &&
        row.status === 'valid' &&
        row.selectedCandidateKey &&
        !row.matchStale &&
        row.applyStatus !== 'applied' &&
        (!failedOnly || row.applyStatus === 'failed')
    );
    if (!rows.length) {
      const message = failedOnly ? 'There are no reviewed failed rows to retry.' : 'Choose and review at least one ready row before Apply.';
      setResult(message);
      onToast(message, 'error');
      return;
    }
    setBusy(failedOnly ? 'staging-retry' : 'staging-apply');
    try {
      const response = await apiCall('post', `/media/import-staging/${activeStagedBatch.id}/apply`, {
        idempotencyKey: globalThis.crypto.randomUUID(),
        expectedMappingRevision: activeStagedBatch.mappingRevision,
        rows: rows.map((row) => ({ id: row.id, expectedRowRevision: row.rowRevision }))
      });
      const refreshed = await apiCall('get', stagedBatchPath(activeStagedBatch.id, activeStagedBatch.rowPage || {}));
      adoptStagedBatch(refreshed?.batch || null);
      setStagedBatches((current) =>
        current.map((batch) => (batch.id === activeStagedBatch.id ? { ...batch, ...refreshed.batch, rows: undefined } : batch))
      );
      const run = response?.run;
      setResult(
        `${run?.createdCount || 0} created · ${run?.updatedCount || 0} updated · ${run?.linkedCount || 0} linked · ${run?.unchangedCount || 0} unchanged · ${run?.failedCount || 0} failed.`
      );
      onToast(
        run?.failedCount ? 'Apply completed with rows needing attention' : 'Selected rows applied',
        run?.failedCount ? 'error' : undefined
      );
      onImported?.();
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not Apply the selected staged rows';
      setResult(message);
      onToast(message, 'error');
    } finally {
      setBusy('');
    }
  };

  const hasActiveLibrary = Boolean(activeLibrary?.id);
  const activeSpaceId = Number(activeLibrary?.space_id || 0) || null;
  const selectedFilePreset = useMemo(() => fileImportPresetById(filePresetId), [filePresetId]);
  const selectedCollectzTemplate = useMemo(() => collectzCsvTemplateById(collectzTemplateId), [collectzTemplateId]);

  useEffect(() => {
    if (section !== 'files' || !hasActiveLibrary) return () => {};
    let active = true;
    apiCall('get', '/media/import-staging?limit=10')
      .then((payload) => {
        if (!active) return;
        const batches = Array.isArray(payload?.batches) ? payload.batches : [];
        setStagedBatches(batches);
      })
      .catch(() => {
        if (active) setStagedBatches([]);
      })
      .finally(() => {
        if (active) setStagingLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiCall, hasActiveLibrary, section]);

  useEffect(() => {
    if (!activeSpaceId) return () => {};
    let active = true;
    apiCall('get', '/media/bookorbit-connections')
      .then((payload) => {
        if (!active) return;
        const connections = Array.isArray(payload?.connections) ? payload.connections : [];
        setBookOrbitConnections(connections);
        setBookOrbitConnectionId((current) =>
          connections.some((connection) => connection.id === current) ? current : connections[0]?.id || ''
        );
      })
      .catch(() => {
        if (!active) return;
        setBookOrbitConnections([]);
        setBookOrbitConnectionId('');
      })
      .finally(() => {
        if (active) setBookOrbitLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activeSpaceId, apiCall, healthRefreshVersion]);

  useEffect(() => {
    if (!hasActiveLibrary || !['overview', 'sources'].includes(section)) return () => {};
    let active = true;

    const workspaceIntegrationsReadback =
      canManageIntegrations && activeSpaceId ? apiCall('get', `/spaces/${activeSpaceId}/integrations`) : Promise.resolve(null);

    Promise.allSettled([
      apiCall('get', '/media/sync-jobs?limit=50'),
      apiCall('get', '/dashboard/summary'),
      apiCall('get', '/capture-items?status=new&limit=1'),
      apiCall('get', '/capture-batches?status=active'),
      workspaceIntegrationsReadback
    ]).then((results) => {
      if (!active) return;
      const errors = [];
      const [jobsResult, dashboardResult, capturesResult, batchesResult, integrationsResult] = results;

      if (jobsResult.status === 'fulfilled' && Array.isArray(jobsResult.value)) setDurableJobs(jobsResult.value);
      else errors.push('recent import jobs');

      if (dashboardResult.status === 'fulfilled') {
        setDashboardProviders(Array.isArray(dashboardResult.value?.providers) ? dashboardResult.value.providers : []);
      } else errors.push('provider configuration');

      if (capturesResult.status === 'fulfilled') setCaptureCounts(capturesResult.value?.review_counts || null);
      else errors.push('Capture Inbox counts');

      if (batchesResult.status === 'fulfilled') {
        setActiveBatchCount(Array.isArray(batchesResult.value?.batches) ? batchesResult.value.batches.length : 0);
      } else errors.push('collection batches');

      if (canManageIntegrations && activeSpaceId) {
        if (integrationsResult.status === 'fulfilled') setWorkspaceIntegrations(integrationsResult.value || null);
        else {
          setWorkspaceIntegrations(null);
          errors.push('workspace integration details');
        }
      } else {
        setWorkspaceIntegrations(null);
      }

      setHealthReadbackErrors(errors);
      setHealthLoading(false);
    });

    return () => {
      active = false;
    };
  }, [activeLibrary?.id, activeSpaceId, apiCall, canManageIntegrations, hasActiveLibrary, healthRefreshVersion, section]);

  const trackedJobs = useMemo(
    () =>
      importJobs
        .filter((job) =>
          ['bookorbit', 'plex', 'kavita', 'cwa', 'cwa_opds', 'metron', 'csv_generic', 'csv_calibre', 'csv_delicious'].includes(job.provider)
        )
        .sort((a, b) => Number(b?.id || 0) - Number(a?.id || 0))
        .slice(0, 30),
    [importJobs]
  );
  const recentJobs = useMemo(() => mergeImportJobs(trackedJobs, durableJobs, 12), [durableJobs, trackedJobs]);

  useEffect(() => {
    const newlyCompleted = trackedJobs.filter((job) => {
      if (job.status !== 'succeeded') return false;
      const id = Number(job.id);
      return id > 0 && !completedJobIdsRef.current.has(id);
    });
    if (newlyCompleted.length === 0) return () => {};
    for (const job of newlyCompleted) completedJobIdsRef.current.add(Number(job.id));
    onImported?.();

    let active = true;
    const newest = newlyCompleted[0];
    apiCall('get', `/media/sync-jobs/${newest.id}/result`)
      .then((fullJob) => {
        if (!active) return;
        const rows = Array.isArray(fullJob?.summary?.auditRows) ? fullJob.summary.auditRows : [];
        if (rows.length === 0) return;
        setAuditRows(rows);
        setAuditName(newest.provider || 'import');
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [apiCall, trackedJobs, onImported]);

  const [headerCompact, setHeaderCompact] = useState(false);
  const handleBodyScroll = useCallback((event) => {
    setHeaderCompact(event.currentTarget.scrollTop > 24);
  }, []);
  const refreshHealth = useCallback(() => {
    setHealthLoading(true);
    setHealthReadbackErrors([]);
    setHealthRefreshVersion((value) => value + 1);
  }, []);
  const importSummary = useMemo(() => summarizeImportJobs(recentJobs), [recentJobs]);
  const plexConfigured = Boolean(dashboardProviders.find((provider) => provider?.id === 'plex')?.configured);
  const sourceHealth = useMemo(
    () => [
      buildImportSourceHealth({ id: 'bookorbit', label: 'BookOrbit', configured: bookOrbitConnections.length > 0, jobs: recentJobs }),
      buildImportSourceHealth({ id: 'plex', label: 'Plex', configured: plexConfigured, jobs: recentJobs })
    ],
    [bookOrbitConnections.length, plexConfigured, recentJobs]
  );
  const connectedSourcesCatalog = useMemo(
    () =>
      buildConnectedSourcesCatalog({
        dashboardProviders,
        bookOrbitConnectionCount: bookOrbitConnections.length,
        workspaceIntegrations,
        jobs: recentJobs
      }),
    [bookOrbitConnections.length, dashboardProviders, recentJobs, workspaceIntegrations]
  );
  const collectionSourceHistory = useMemo(
    () =>
      recentJobs.filter((job) =>
        ['bookorbit', 'plex', 'kavita', 'cwa', 'cwa_opds', 'metron'].includes(String(job?.provider || '').toLowerCase())
      ),
    [recentJobs]
  );
  const openCaptureCount = Number(captureCounts?.all || 0);

  const header = (
    <ImportWorkspaceHeader
      activeSection={section}
      compact={headerCompact}
      onNavigate={onNavigate}
      actions={
        ['overview', 'sources'].includes(section) && hasActiveLibrary ? (
          <button type="button" className="btn-secondary btn-sm" onClick={refreshHealth} disabled={healthLoading}>
            {healthLoading ? <Spinner size={14} /> : null}
            Refresh
          </button>
        ) : null
      }
    />
  );

  return (
    <FixedPageShell
      header={header}
      headerInnerClassName="w-full max-w-7xl"
      bodyInnerClassName="w-full max-w-7xl space-y-6 p-4 sm:p-6"
      onBodyScroll={handleBodyScroll}
      headerTestId="import-page-header"
      bodyTestId="import-page-body"
    >
      <div
        id={`import-workspace-tabs-panel-${section}`}
        role="tabpanel"
        aria-labelledby={`import-workspace-tabs-tab-${section}`}
        className="max-w-4xl space-y-6"
      >
        {section === 'overview' ? (
          <div className="space-y-6">
            <section className="space-y-2" aria-labelledby="import-overview-heading">
              <h2 id="import-overview-heading" className="text-base font-semibold text-ink">
                Import overview
              </h2>
              <p className="max-w-2xl text-sm text-dim">
                Intake health and recent outcomes for the active library. Counts below are a bounded operational snapshot, not all-time
                totals.
              </p>
            </section>

            {!hasActiveLibrary ? (
              <section className="border-y border-edge/70 py-5" aria-label="Import overview unavailable">
                <p className="text-sm font-medium text-ink">Choose a library to inspect import health.</p>
                <p className="mt-1 text-sm text-dim">Import evidence is scoped to the active workspace and library.</p>
              </section>
            ) : (
              <>
                {healthReadbackErrors.length > 0 ? (
                  <section className="border-y border-warn/40 bg-warn/10 px-3 py-3" aria-label="Partial import health evidence">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-warn">Some import health evidence is unavailable.</p>
                        <p className="mt-1 text-xs text-dim">
                          Could not load {healthReadbackErrors.join(', ')}. Available evidence remains visible.
                        </p>
                      </div>
                      <button type="button" className="btn-secondary btn-sm" onClick={refreshHealth}>
                        Retry
                      </button>
                    </div>
                  </section>
                ) : null}

                <section aria-labelledby="import-health-summary-heading">
                  <div className="mb-3 flex items-baseline justify-between gap-3">
                    <h3 id="import-health-summary-heading" className="text-sm font-semibold text-ink">
                      Current intake
                    </h3>
                    {healthLoading ? (
                      <span className="flex items-center gap-2 text-xs text-ghost">
                        <Spinner size={12} /> Updating
                      </span>
                    ) : null}
                  </div>
                  <div
                    className="grid grid-cols-1 border-y border-edge/70 sm:grid-cols-2 lg:grid-cols-4"
                    role="region"
                    aria-label="Import health summary"
                  >
                    <button
                      type="button"
                      className="border-b border-edge/70 px-3 py-4 text-left transition hover:bg-panel/40 sm:border-r lg:border-b-0"
                      onClick={() => onNavigate?.('library-import-review')}
                    >
                      <span className="block text-2xl font-semibold tabular-nums text-ink">{openCaptureCount + activeBatchCount}</span>
                      <span className="mt-1 block text-xs text-ghost">Open review work</span>
                      <span className="mt-1 block text-[11px] text-dim">
                        {openCaptureCount} captures · {activeBatchCount} {activeBatchCount === 1 ? 'batch' : 'batches'}
                      </span>
                    </button>
                    <div className="border-b border-edge/70 px-3 py-4 lg:border-b-0 lg:border-r">
                      <span className="block text-2xl font-semibold tabular-nums text-ink">{importSummary.running}</span>
                      <span className="mt-1 block text-xs text-ghost">Running or queued</span>
                    </div>
                    <div className="border-b border-edge/70 px-3 py-4 sm:border-b-0 sm:border-r">
                      <span className="block text-2xl font-semibold tabular-nums text-ok">{importSummary.completed}</span>
                      <span className="mt-1 block text-xs text-ghost">Recently completed</span>
                    </div>
                    <div className="px-3 py-4">
                      <span className={`block text-2xl font-semibold tabular-nums ${importSummary.failed ? 'text-err' : 'text-ink'}`}>
                        {importSummary.failed}
                      </span>
                      <span className="mt-1 block text-xs text-ghost">Recent failures</span>
                    </div>
                  </div>
                </section>

                <section aria-labelledby="import-source-health-heading">
                  <div className="mb-3 flex items-baseline justify-between gap-3">
                    <h3 id="import-source-health-heading" className="text-sm font-semibold text-ink">
                      Collection source health
                    </h3>
                    <button
                      type="button"
                      className="text-xs font-medium text-accent hover:underline"
                      onClick={() => onNavigate?.('library-import-sources')}
                    >
                      Connected Sources →
                    </button>
                  </div>
                  <div className="divide-y divide-edge/70 border-y border-edge/70">
                    {sourceHealth.map((source) => (
                      <button
                        key={source.id}
                        type="button"
                        className="grid w-full gap-2 py-4 text-left transition hover:bg-panel/40 sm:grid-cols-[9rem_10rem_1fr_auto] sm:items-center sm:gap-4"
                        onClick={() => onNavigate?.('library-import-sources')}
                      >
                        <span className="text-sm font-medium text-ink">{source.label}</span>
                        <span className={`w-fit rounded-full border px-2 py-0.5 text-xs font-medium ${source.tone}`}>
                          {source.stateLabel}
                        </span>
                        <span className="text-xs text-dim">{source.reason}</span>
                        <span className="text-[11px] text-ghost">{formatEvidenceTime(source.evidenceAt)}</span>
                      </button>
                    ))}
                  </div>
                </section>

                <section aria-labelledby="recent-import-outcomes-heading">
                  <div className="mb-3 flex flex-wrap items-baseline justify-between gap-3">
                    <div>
                      <h3 id="recent-import-outcomes-heading" className="text-sm font-semibold text-ink">
                        Recent outcomes
                      </h3>
                      <p className="mt-1 text-xs text-ghost">
                        Across the {recentJobs.length} most recent import job{recentJobs.length === 1 ? '' : 's'} available in this scope.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums text-dim" aria-label="Recent outcome totals">
                      <span>
                        <strong className="text-ink">{importSummary.created}</strong> created
                      </span>
                      <span>
                        <strong className="text-ink">{importSummary.updated}</strong> updated
                      </span>
                      <span>
                        <strong className="text-ink">{importSummary.skipped}</strong> skipped
                      </span>
                      <span>
                        <strong className={importSummary.errors ? 'text-err' : 'text-ink'}>{importSummary.errors}</strong> errors
                      </span>
                    </div>
                  </div>
                  {recentJobs.length > 0 ? (
                    <div className="divide-y divide-edge/70 border-y border-edge/70" aria-label="Recent import jobs">
                      {recentJobs.slice(0, 6).map((job) => {
                        const outcomes = importJobOutcomes(job);
                        const reviewCount = Number(
                          job?.summary?.duplicateTitleReviewRows ||
                            (job?.provider === 'bookorbit' ? 0 : job?.summary?.diagnosticsFlagged) ||
                            0
                        );
                        const typeTransitionReviewCount = Number(job?.summary?.typeTransitionReviewRows || 0);
                        return (
                          <div key={job.id} className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-ink">
                                {job.provider} · Job #{job.id}
                              </p>
                              <p className="mt-1 text-xs text-ghost">
                                {formatEvidenceTime(job.updated_at || job.created_at)} · {importJobStatusLabel(job)}
                              </p>
                              {reviewCount > 0 ? (
                                <p className="mt-1 text-xs text-warn">
                                  {reviewCount} provider record{reviewCount === 1 ? '' : 's'} need audit review.
                                </p>
                              ) : null}
                              {typeTransitionReviewCount > 0 ? (
                                <p className="mt-1 text-xs text-warn">
                                  {typeTransitionReviewCount} BookOrbit type change{typeTransitionReviewCount === 1 ? '' : 's'} need audit
                                  review.
                                </p>
                              ) : null}
                            </div>
                            <p className="text-xs tabular-nums text-dim">
                              {outcomes.created} created · {outcomes.updated} updated · {outcomes.skipped} skipped · {outcomes.errors}{' '}
                              errors
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="border-y border-edge/70 py-5">
                      <p className="text-sm font-medium text-ink">No recent import jobs</p>
                      <p className="mt-1 text-sm text-dim">Run a connected-source sync or choose a file import when you are ready.</p>
                    </div>
                  )}
                </section>
              </>
            )}

            <section aria-labelledby="import-destinations-heading">
              <h3 id="import-destinations-heading" className="mb-2 text-sm font-semibold text-ink">
                Import workspace
              </h3>
              <div className="divide-y divide-edge/70 border-y border-edge/70" aria-label="Import destinations">
                {[
                  {
                    tab: 'library-import-review',
                    title: 'Review Queue',
                    detail: 'Review captures and authenticated collection batches before they change your library.'
                  },
                  {
                    tab: 'library-import-sources',
                    title: 'Connected Sources',
                    detail: 'Check BookOrbit and Plex availability, recent activity, and manual sync controls.'
                  },
                  {
                    tab: 'library-import-files',
                    title: 'File Import',
                    detail: 'Import CollectZ CSV, Calibre, or Delicious Library exports.'
                  }
                ].map((destination) => (
                  <button
                    key={destination.tab}
                    type="button"
                    className="grid w-full gap-1 py-4 text-left transition-colors hover:bg-panel/40 sm:grid-cols-[11rem_1fr_auto] sm:items-center sm:gap-4"
                    onClick={() => onNavigate?.(destination.tab)}
                  >
                    <span className="text-sm font-medium text-ink">{destination.title}</span>
                    <span className="text-sm text-dim">{destination.detail}</span>
                    <span className="text-xs font-medium text-accent" aria-hidden="true">
                      Open →
                    </span>
                  </button>
                ))}
              </div>
            </section>
          </div>
        ) : null}

        {section === 'sources' ? (
          <div className="space-y-7">
            <section className="space-y-2" aria-labelledby="connected-sources-heading">
              <h2 id="connected-sources-heading" className="text-base font-semibold text-ink">
                Connected sources
              </h2>
              <p className="max-w-2xl text-sm text-dim">
                Collection sources bring owned-library records into CollectZ. Enrichment services add metadata, identifiers, artwork, OCR,
                or valuation evidence to supported workflows.
              </p>
              {!canManageIntegrations ? (
                <p className="text-xs text-ghost">Configuration changes require workspace integration-management permission.</p>
              ) : null}
            </section>

            {!hasActiveLibrary ? (
              <section className="border-y border-edge/70 py-5" aria-label="Connected sources unavailable">
                <p className="text-sm font-medium text-ink">Choose a library to inspect connected-source activity.</p>
                <p className="mt-1 text-sm text-dim">Configuration belongs to the workspace; activity is scoped to the active library.</p>
              </section>
            ) : (
              <>
                {healthReadbackErrors.length > 0 ? (
                  <section className="border-y border-warn/40 bg-warn/10 px-3 py-3" aria-label="Partial connected source evidence">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <p className="text-sm font-medium text-warn">Some connected-source evidence is unavailable.</p>
                        <p className="mt-1 text-xs text-dim">
                          Could not load {healthReadbackErrors.join(', ')}. Available configuration and activity remain visible.
                        </p>
                      </div>
                      <button type="button" className="btn-secondary btn-sm" onClick={refreshHealth}>
                        Retry
                      </button>
                    </div>
                  </section>
                ) : null}

                <section aria-labelledby="collection-sources-heading">
                  <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                    <div>
                      <h3 id="collection-sources-heading" className="text-sm font-semibold text-ink">
                        Collection sources
                      </h3>
                      <p className="mt-1 text-xs text-ghost">
                        Sources that can contribute collection records through their own import contract.
                      </p>
                    </div>
                    {canManageIntegrations ? (
                      <button type="button" className="btn-ghost btn-sm" onClick={() => onNavigate?.('space-manage')}>
                        Workspace integration settings
                      </button>
                    ) : null}
                  </div>

                  <div className="divide-y divide-edge/70 border-y border-edge/70" role="list" aria-label="Collection sources">
                    {connectedSourcesCatalog.collectionSources.map((source) => {
                      const outcomes = source.latestJob ? importJobOutcomes(source.latestJob) : null;
                      const isBookOrbit = source.id === 'bookorbit';
                      const isPlex = source.id === 'plex';
                      const isKavita = source.id === 'kavita';
                      const isMetron = source.id === 'metron';
                      return (
                        <article key={source.id} role="listitem" className="grid gap-4 py-5 lg:grid-cols-[minmax(0,1fr)_15rem]">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <h4 className="text-sm font-semibold text-ink">{source.label}</h4>
                              <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${source.tone}`}>
                                {source.stateLabel}
                              </span>
                              {isBookOrbit && !bookOrbitLoading ? (
                                <span className="text-xs text-ghost">
                                  {bookOrbitConnections.length} connection{bookOrbitConnections.length === 1 ? '' : 's'}
                                </span>
                              ) : null}
                            </div>
                            <p className="mt-2 text-sm text-dim">{source.description}</p>
                            <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                              <div>
                                <dt className="text-ghost">Current evidence</dt>
                                <dd className="mt-0.5 text-dim">{source.reason}</dd>
                              </div>
                              <div>
                                <dt className="text-ghost">Supported activity</dt>
                                <dd className="mt-0.5 text-dim">{source.capability}</dd>
                              </div>
                              <div>
                                <dt className="text-ghost">Update cadence</dt>
                                <dd className="mt-0.5 text-dim">{source.updateCadence}</dd>
                              </div>
                              <div>
                                <dt className="text-ghost">Evidence time</dt>
                                <dd className="mt-0.5 text-dim">{formatEvidenceTime(source.evidenceAt || source.lastEventAt)}</dd>
                              </div>
                              <div>
                                <dt className="text-ghost">Latest bounded outcome</dt>
                                <dd className="mt-0.5 text-dim">
                                  {outcomes
                                    ? `${outcomes.created} created · ${outcomes.updated} updated · ${outcomes.skipped} skipped · ${outcomes.errors} errors`
                                    : 'No durable job outcome in this readback window'}
                                </dd>
                              </div>
                            </dl>
                          </div>

                          <div className="flex flex-col items-start gap-2 lg:items-stretch lg:justify-center">
                            {isBookOrbit && bookOrbitLoading ? (
                              <span className="flex items-center gap-2 text-sm text-ghost">
                                <Spinner size={14} /> Checking connections…
                              </span>
                            ) : null}
                            {isBookOrbit && bookOrbitConnections.length > 0 ? (
                              <>
                                <label className="sr-only" htmlFor="bookorbit-import-connection">
                                  BookOrbit server
                                </label>
                                <select
                                  id="bookorbit-import-connection"
                                  className="select w-full"
                                  value={bookOrbitConnectionId}
                                  onChange={(event) => setBookOrbitConnectionId(event.target.value)}
                                >
                                  {bookOrbitConnections.map((connection) => (
                                    <option key={connection.id} value={connection.id}>
                                      {connection.displayName}
                                    </option>
                                  ))}
                                </select>
                                <button
                                  type="button"
                                  onClick={runBookOrbitImport}
                                  className="btn-secondary btn-sm w-full"
                                  disabled={busy === 'bookorbit' || !bookOrbitConnectionId}
                                >
                                  {busy === 'bookorbit' ? <Spinner size={14} /> : <Icons.Upload />}Sync now
                                </button>
                              </>
                            ) : null}
                            {isPlex && canImportPlex ? (
                              <button
                                type="button"
                                onClick={runPlexImport}
                                className="btn-secondary btn-sm w-full"
                                disabled={busy === 'plex'}
                              >
                                {busy === 'plex' ? <Spinner size={14} /> : <Icons.Upload />}Sync now
                              </button>
                            ) : null}
                            {isKavita && source.state !== 'not_configured' && canManageIntegrations ? (
                              <button
                                type="button"
                                onClick={runKavitaImport}
                                className="btn-secondary btn-sm w-full"
                                disabled={busy === 'kavita'}
                              >
                                {busy === 'kavita' ? <Spinner size={14} /> : <Icons.Upload />}Sync now
                              </button>
                            ) : null}
                            {isMetron && source.state !== 'not_configured' && canManageIntegrations ? (
                              <button
                                type="button"
                                onClick={runMetronImport}
                                className="btn-secondary btn-sm w-full"
                                disabled={busy === 'metron'}
                              >
                                {busy === 'metron' ? <Spinner size={14} /> : <Icons.Upload />}Sync now
                              </button>
                            ) : null}
                            {source.latestJob ? (
                              <a href="#connected-source-history" className="btn-ghost btn-sm w-full justify-center">
                                View recent history
                              </a>
                            ) : null}
                          </div>
                        </article>
                      );
                    })}
                  </div>
                </section>

                <section aria-labelledby="enrichment-services-heading">
                  <div className="mb-3">
                    <h3 id="enrichment-services-heading" className="text-sm font-semibold text-ink">
                      Enrichment services
                    </h3>
                    <p className="mt-1 text-xs text-ghost">
                      Configuration state only. These services support specific lookup and enrichment workflows; they are not collection
                      imports.
                    </p>
                  </div>
                  <div className="grid border-y border-edge/70 md:grid-cols-2" role="list" aria-label="Enrichment services">
                    {connectedSourcesCatalog.enrichmentServices.map((service, index) => (
                      <article
                        key={service.id}
                        role="listitem"
                        className={`py-4 md:px-4 ${index > 0 ? 'border-t border-edge/70 md:border-t-0' : ''} ${
                          index % 2 === 1 ? 'md:border-l md:border-edge/70' : ''
                        } ${index >= 2 ? 'md:border-t md:border-edge/70' : ''}`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-sm font-medium text-ink">{service.label}</h4>
                          <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${service.tone}`}>
                            {service.stateLabel}
                          </span>
                        </div>
                        <p className="mt-2 text-sm text-dim">{service.description}</p>
                        <p className="mt-2 text-xs text-ghost">{service.capability}</p>
                      </article>
                    ))}
                  </div>
                </section>

                <section id="connected-source-history" className="scroll-mt-40" aria-labelledby="connected-source-history-heading">
                  <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
                    <div>
                      <h3 id="connected-source-history-heading" className="text-sm font-semibold text-ink">
                        Recent collection-source activity
                      </h3>
                      <p className="mt-1 text-xs text-ghost">
                        Bounded to {collectionSourceHistory.length} collection-source job{collectionSourceHistory.length === 1 ? '' : 's'}{' '}
                        in the current readback window.
                      </p>
                    </div>
                    <button type="button" className="btn-ghost btn-sm" onClick={() => onNavigate?.('library-import-review')}>
                      Open Review Queue
                    </button>
                  </div>
                  {collectionSourceHistory.length > 0 ? (
                    <div className="divide-y divide-edge/70 border-y border-edge/70" aria-label="Recent connected source jobs">
                      {collectionSourceHistory.slice(0, 8).map((job) => {
                        const outcomes = importJobOutcomes(job);
                        return (
                          <div key={job.id} className="grid gap-1 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4">
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-ink">
                                {job.provider} · Job #{job.id}
                              </p>
                              <p className="mt-1 text-xs text-ghost">
                                {formatEvidenceTime(job.updated_at || job.created_at)} · {importJobStatusLabel(job)}
                              </p>
                            </div>
                            <p className="text-xs tabular-nums text-dim">
                              {outcomes.created} created · {outcomes.updated} updated · {outcomes.skipped} skipped · {outcomes.errors}{' '}
                              errors
                            </p>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="border-y border-edge/70 py-5">
                      <p className="text-sm font-medium text-ink">No recent collection-source jobs</p>
                      <p className="mt-1 text-sm text-dim">
                        Configured sources remain visible above even when this bounded history is empty.
                      </p>
                    </div>
                  )}
                </section>
              </>
            )}
          </div>
        ) : null}

        {section === 'files' ? (
          <div className="space-y-7">
            <section className="space-y-2" aria-labelledby="file-import-heading">
              <h2 id="file-import-heading" className="text-base font-semibold text-ink">
                New file import
              </h2>
              <p className="max-w-2xl text-sm text-dim">
                Choose the export format before selecting a file. CollectZ detects the schema and stores a review-only preview in the active
                library; no collection records change during this step.
              </p>
            </section>

            <fieldset>
              <legend className="text-sm font-semibold text-ink">Import preset</legend>
              <p className="mt-1 text-xs text-ghost">Select the application or template that produced the CSV.</p>
              <div className="mt-3 grid border-y border-edge/70 sm:grid-cols-3" aria-label="File import presets">
                {FILE_IMPORT_PRESETS.map((preset, index) => {
                  const selected = preset.id === selectedFilePreset.id;
                  return (
                    <label
                      key={preset.id}
                      className={`relative cursor-pointer px-3 py-4 transition-colors focus-within:outline-none focus-within:ring-2 focus-within:ring-accent/70 focus-within:ring-inset ${
                        index > 0 ? 'border-t border-edge/70 sm:border-t-0 sm:border-l' : ''
                      } ${selected ? 'bg-panel text-ink ring-1 ring-inset ring-ink' : 'text-dim hover:bg-panel/40'}`}
                    >
                      <input
                        type="radio"
                        name="file-import-preset"
                        value={preset.id}
                        checked={selected}
                        onChange={() => setFilePresetId(preset.id)}
                        className="sr-only"
                      />
                      <span className="flex items-center justify-between gap-3">
                        <span className="text-sm font-medium">{preset.label}</span>
                        <span className={`text-[11px] font-medium ${selected ? 'text-accent' : 'text-ghost'}`} aria-hidden="true">
                          {selected ? 'Selected' : 'Choose'}
                        </span>
                      </span>
                      <span className="mt-1 block text-xs text-ghost">{preset.sourceLabel}</span>
                    </label>
                  );
                })}
              </div>
            </fieldset>

            <section className="border-y border-edge/70 py-5" aria-labelledby="selected-file-preset-heading">
              <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
                <div className="min-w-0">
                  <p className="text-xs font-medium uppercase tracking-wide text-ghost">Selected preset</p>
                  <h3 id="selected-file-preset-heading" className="mt-1 text-lg font-semibold text-ink">
                    {selectedFilePreset.label}
                  </h3>
                  <p className="mt-2 max-w-2xl text-sm text-dim">{selectedFilePreset.description}</p>
                  <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-3">
                    <div>
                      <dt className="text-ghost">Accepted source</dt>
                      <dd className="mt-1 text-dim">{selectedFilePreset.sourceLabel}</dd>
                    </div>
                    <div>
                      <dt className="text-ghost">Destination</dt>
                      <dd className="mt-1 text-dim">{selectedFilePreset.destination}</dd>
                    </div>
                    <div>
                      <dt className="text-ghost">Matching</dt>
                      <dd className="mt-1 text-dim">{selectedFilePreset.matching}</dd>
                    </div>
                  </dl>
                </div>

                <div className="space-y-3 lg:border-l lg:border-edge/70 lg:pl-5">
                  <div>
                    <p className="text-xs text-ghost">Import into</p>
                    <p className="mt-1 text-sm font-medium text-ink">{activeLibrary?.name || 'No active library selected'}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="btn-primary w-full"
                    disabled={Boolean(busy) || !hasActiveLibrary || !canManageContent}
                  >
                    {busy === 'staging' ? <Spinner size={14} /> : <Icons.Upload />}
                    {busy === 'staging' ? `Staging ${selectedFilePreset.label}…` : selectedFilePreset.chooseLabel}
                  </button>
                  {selectedFilePreset.templatePath ? (
                    <div className="space-y-2">
                      <label htmlFor="collectz-csv-template" className="block text-xs text-ghost">
                        Starter template
                      </label>
                      <select
                        id="collectz-csv-template"
                        value={selectedCollectzTemplate.id}
                        onChange={(event) => setCollectzTemplateId(event.target.value)}
                        className="input w-full"
                      >
                        {COLLECTZ_CSV_TEMPLATES.map((template) => (
                          <option key={template.id} value={template.id}>
                            {template.label}
                          </option>
                        ))}
                      </select>
                      <a
                        href={`${apiUrl}${selectedFilePreset.templatePath}?template=${encodeURIComponent(selectedCollectzTemplate.id)}`}
                        className="btn-secondary w-full justify-center"
                        download
                      >
                        <Icons.Download /> Download {selectedCollectzTemplate.label} template
                      </a>
                    </div>
                  ) : null}
                  {!hasActiveLibrary ? <p className="text-xs text-warn">Choose a library before selecting an import file.</p> : null}
                  {!canManageContent ? (
                    <p className="text-xs text-ghost">Viewer access is read-only. Import controls are unavailable.</p>
                  ) : null}
                </div>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                aria-label={`${selectedFilePreset.label} file`}
                onChange={async (event) => {
                  const file = event.target.files?.[0];
                  await runCsvImport(file, selectedFilePreset);
                  event.target.value = '';
                }}
              />
            </section>

            {activeStagedBatch && canManageContent ? (
              <StagedImportReviewWorkspace
                key={activeStagedBatch.id}
                batch={activeStagedBatch}
                busy={busy}
                mappingDraft={mappingDraft}
                rowDraft={stagedRowDraft}
                rowReviewOpen={stagedRowReviewOpen}
                setMappingDraft={setMappingDraft}
                setRowDraft={setStagedRowDraft}
                onCloseRow={() => setStagedRowReviewOpen(false)}
                onOpenRow={openStagedRow}
                onSaveMapping={saveStagingMapping}
                onRefreshMatches={refreshStagedMatches}
                onSaveRow={saveStagedRow}
                onPreviewEnrichment={previewStagedRowEnrichment}
                onApply={applyStagedRows}
                onCancel={cancelStagedImport}
                onLoadRows={loadStagedRows}
              />
            ) : activeStagedBatch ? (
              <section className="rounded-lg border border-edge bg-surface/40 p-4">
                <h3 className="text-sm font-semibold text-ink">{activeStagedBatch.filename}</h3>
                <p className="mt-1 text-xs text-ghost">
                  Viewer access can inspect staged history but cannot change mappings, review decisions, or Apply records.
                </p>
              </section>
            ) : null}

            <section aria-labelledby="staged-history-heading">
              <h3 id="staged-history-heading" className="text-sm font-semibold text-ink">
                Recent staged files
              </h3>
              {stagingLoading ? <p className="mt-2 text-xs text-ghost">Loading staged history…</p> : null}
              {!stagingLoading && stagedBatches.length === 0 ? (
                <p className="mt-2 text-xs text-ghost">No staged files in this library yet.</p>
              ) : null}
              <div className="mt-2 divide-y divide-edge/60 border-y border-edge/70">
                {stagedBatches.map((batch) => (
                  <button
                    key={batch.id}
                    type="button"
                    className="grid w-full gap-1 py-3 text-left sm:grid-cols-[1fr_auto_auto] sm:items-center sm:gap-4"
                    onClick={async () => {
                      const response = await apiCall('get', stagedBatchPath(batch.id));
                      adoptStagedBatch(response?.batch || null);
                    }}
                  >
                    <span className="text-sm text-ink">{batch.filename}</span>
                    <span className="text-xs text-dim">{batch.rowCount} rows</span>
                    <span className="text-xs capitalize text-ghost">{batch.status}</span>
                  </button>
                ))}
              </div>
            </section>
          </div>
        ) : null}

        {result && (
          <pre aria-live="polite" className="border-t border-edge/60 pt-4 text-xs text-dim whitespace-pre-wrap">
            {result}
          </pre>
        )}
        {auditRows.length > 0 && (
          <div className="space-y-2">
            {auditRows.some((row) => row?.status === 'review_required') ? (
              <p className="text-xs text-warn">
                BookOrbit proposed a book/comic type change that could not be applied safely. The existing item was preserved; download the
                audit for the reason and affected fields.
              </p>
            ) : null}
            {auditRows.some((row) => row?.diagnostic_flagged) ? (
              <p className="text-xs text-warn">
                The audit report identifies distinct provider records that share visible metadata; review them before merging anything.
              </p>
            ) : null}
            <button onClick={downloadAudit} className="btn-secondary">
              <Icons.Download />
              Download Audit CSV
            </button>
          </div>
        )}
      </div>
    </FixedPageShell>
  );
}
