import { notifyAttentionChanged } from './app/AttentionMenu';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FixedPageShell, UtilityPageHeader } from './app/AppPrimitives';
import { COLLECTZ_CSV_TEMPLATES, FILE_IMPORT_PRESETS, collectzCsvTemplateById, fileImportPresetById } from './fileImportPresets';
import ImportWorkspaceHeader from './ImportWorkspaceHeader';
import StagedImportReviewWorkspace from './StagedImportReviewWorkspace';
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
  apiUrl,
  Icons,
  Spinner,
  activeLibrary = null,
  onNavigate,
  reviewingFile = false,
  onOpenStagedFile,
  canManageContent = true
}) {
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState('');
  const [filePresetId, setFilePresetId] = useState('collectz');
  const [collectzTemplateId, setCollectzTemplateId] = useState('mixed');
  const [activeStagedBatch, setActiveStagedBatch] = useState(null);
  const [activeStagedRowId, setActiveStagedRowId] = useState(null);
  const [stagedRowDraft, setStagedRowDraft] = useState(null);
  const [stagedRowReviewOpen, setStagedRowReviewOpen] = useState(false);
  const [mappingDraft, setMappingDraft] = useState({});
  const fileInputRef = useRef(null);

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

  const runCsvImport = async (file, preset) => {
    if (!file) return;
    const selectedPreset = preset || fileImportPresetById(filePresetId);
    setBusy('staging');
    setResult('');
    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('preset', selectedPreset.id);
      const res = await apiCall('post', '/media/import-staging', formData, {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      if (!res?.batch?.id) throw new Error('Missing staged import receipt');
      adoptStagedBatch(res.batch);
      onOpenStagedFile(res.batch.id);
      notifyAttentionChanged();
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
      notifyAttentionChanged();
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
      const run = response?.run;
      setResult(
        `${run?.createdCount || 0} created · ${run?.updatedCount || 0} updated · ${run?.linkedCount || 0} linked · ${run?.unchangedCount || 0} unchanged · ${run?.failedCount || 0} failed.`
      );
      onToast(
        run?.failedCount ? 'Apply completed with rows needing attention' : 'Selected rows applied',
        run?.failedCount ? 'error' : undefined
      );
      onImported?.();
      notifyAttentionChanged();
    } catch (error) {
      const message = error?.response?.data?.error || 'Could not Apply the selected staged rows';
      setResult(message);
      onToast(message, 'error');
    } finally {
      setBusy('');
    }
  };

  const hasActiveLibrary = Boolean(activeLibrary?.id);
  const selectedFilePreset = useMemo(() => fileImportPresetById(filePresetId), [filePresetId]);
  const selectedCollectzTemplate = useMemo(() => collectzCsvTemplateById(collectzTemplateId), [collectzTemplateId]);

  const [initialBatchId] = useState(() => new URLSearchParams(window.location.search).get('file'));
  const [initialBatchRequest, setInitialBatchRequest] = useState(Boolean(initialBatchId));
  useEffect(() => {
    if (!initialBatchId || !initialBatchRequest) return undefined;
    let active = true;
    apiCall('get', stagedBatchPath(encodeURIComponent(initialBatchId)))
      .then((payload) => {
        if (active) adoptStagedBatch(payload?.batch || null);
      })
      .catch(() => {
        if (active) setResult('This staged file is unavailable.');
      })
      .finally(() => {
        if (active) setInitialBatchRequest(false);
      });
    return () => {
      active = false;
    };
  }, [apiCall, adoptStagedBatch, initialBatchId, initialBatchRequest]);

  const [headerCompact, setHeaderCompact] = useState(false);
  const handleBodyScroll = useCallback((event) => {
    setHeaderCompact(event.currentTarget.scrollTop > 24);
  }, []);
  const header = reviewingFile ? (
    <UtilityPageHeader
      title="Review"
      compact={headerCompact}
      actions={<a className="btn-secondary btn-sm" href="/dashboard/review/intake?kind=files">Back to staged files</a>}
    />
  ) : (
    <ImportWorkspaceHeader activeSection="files" compact={headerCompact} onNavigate={onNavigate} />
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
        id={reviewingFile ? undefined : 'import-workspace-tabs-panel-files'}
        role={reviewingFile ? undefined : 'tabpanel'}
        aria-labelledby={reviewingFile ? undefined : 'import-workspace-tabs-tab-files'}
        className="max-w-4xl space-y-6"
      >
        <div className="space-y-7">
          {!reviewingFile && (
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
            </div>
          )}

          {reviewingFile && initialBatchRequest && <p role="status">Loading staged file…</p>}
          {reviewingFile && (activeStagedBatch && canManageContent ? (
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
            ) : null)}
        </div>

        {result && (
          <pre aria-live="polite" className="border-t border-edge/60 pt-4 text-xs text-dim whitespace-pre-wrap">
            {result}
          </pre>
        )}
      </div>
    </FixedPageShell>
  );
}
