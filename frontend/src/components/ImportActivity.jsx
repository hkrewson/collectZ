import { stagedFileReviewUrl } from './app/dashboardRouting';
import { useEffect, useState } from 'react';
import { FixedPageShell, SectionTabs } from './app/AppPrimitives';
import ImportWorkspaceHeader from './ImportWorkspaceHeader';
import SyncJobDetailDrawer from './SyncJobDetailDrawer';
import { importJobOutcomes, mergeImportJobs } from './importHealth';

const SECTIONS = [
  { id: 'runs', label: 'Runs' },
  { id: 'files', label: 'Files' }
];

export const IMPORT_PROVIDERS = ['bookorbit', 'plex', 'kavita', 'cwa', 'cwa_opds', 'metron', 'csv_generic', 'csv_calibre', 'csv_delicious'];

function RunOutcomes({ job }) {
  const { created, updated, skipped, errors } = importJobOutcomes(job);
  return (
    <span className="text-xs text-dim">
      {created} created · {updated} updated · {skipped} skipped · {errors} errors
    </span>
  );
}

export default function ImportActivity({ apiCall, onNavigate, canManageIntegrations, importJobs, Spinner }) {
  const query = new URLSearchParams(window.location.search);
  const [jobId, setJobId] = useState(() => Number(query.get('job')) || null);
  const [section, setSection] = useState(() => (query.get('view') === 'files' ? 'files' : 'runs'));
  const [source, setSource] = useState('');
  const [status, setStatus] = useState('');
  const [revision, setRevision] = useState(0);
  const [response, setResponse] = useState(null);
  const current = response?.revision === revision ? response : null;

  useEffect(() => {
    let active = true;
    Promise.allSettled([apiCall('get', '/media/sync-jobs?limit=50'), apiCall('get', '/media/import-staging?limit=50')]).then(
      ([runs, files]) => {
        if (active) setResponse({ revision, runs, files });
      }
    );
    return () => {
      active = false;
    };
  }, [apiCall, revision]);

  const isImport = (job) => IMPORT_PROVIDERS.includes(job.provider);
  const jobs = mergeImportJobs(importJobs.filter(isImport), (current?.runs.value || []).filter(isImport), 50);
  const visibleJobs = jobs.filter((job) => (!status || job.status === status) && (!source || job.provider === source));
  const batches = current?.files.value?.batches || [];
  const error = current?.[section]?.status === 'rejected';
  const openJob = (nextJobId) => {
    const url = new URL(window.location.href);
    if (nextJobId) url.searchParams.set('job', nextJobId);
    else url.searchParams.delete('job');
    window.history.replaceState(window.history.state, '', url);
    setJobId(nextJobId);
  };

  return (
    <FixedPageShell
      header={
        <ImportWorkspaceHeader
          activeSection="activity"
          onNavigate={onNavigate}
          actions={
            <div className="flex flex-wrap gap-2">
              {canManageIntegrations && (
                <button type="button" className="btn-secondary btn-sm" onClick={() => onNavigate('admin-integrations')}>
                  Manage integrations
                </button>
              )}
              <button type="button" className="btn-secondary btn-sm" disabled={!current} onClick={() => setRevision((value) => value + 1)}>
                Refresh
              </button>
            </div>
          }
        />
      }
      headerInnerClassName="w-full max-w-7xl"
      bodyInnerClassName="w-full max-w-4xl space-y-4 p-4 sm:p-6"
      bodyInnerId="import-workspace-tabs-panel-activity"
      bodyInnerRole="tabpanel"
      bodyInnerAriaLabelledBy="import-workspace-tabs-tab-activity"
    >
      <SectionTabs tabs={SECTIONS} activeId={section} onChange={setSection} ariaLabel="Import activity" idBase="import-activity" />
      {!current && (
        <p role="status" className="text-sm text-dim">
          Loading activity…
        </p>
      )}
      {error && (
        <p role="alert" className="text-sm text-err">
          Could not load {section === 'runs' ? 'import runs' : 'file history'}.
        </p>
      )}
      {section === 'runs' && (
        <div className="space-y-3" role="tabpanel" id="import-activity-panel-runs" aria-labelledby="import-activity-tab-runs">
          <div className="flex flex-wrap gap-2">
            <select className="select" aria-label="Run source" value={source} onChange={(event) => setSource(event.target.value)}>
              <option value="">All sources</option>
              {[...new Set(jobs.map((job) => job.provider))].sort().map((provider) => (
                <option key={provider}>{provider}</option>
              ))}
            </select>
            <select className="select" aria-label="Run status" value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">All statuses</option>
              {['queued', 'running', 'succeeded', 'failed', 'cancelled'].map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </div>
          {current && !error && !visibleJobs.length && <p className="text-sm text-dim">No matching import runs.</p>}
          <ul className="divide-y divide-edge border-y border-edge">
            {visibleJobs.map((job) => (
              <li key={job.id}>
                <button
                  type="button"
                  className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 py-3 text-left hover:bg-panel"
                  onClick={() => openJob(job.id)}
                >
                  <span className="min-w-32 flex-1 font-medium text-ink">
                    {job.provider} · #{job.id}
                  </span>
                  <span className="text-sm text-dim">{job.status}</span>
                  {job.status === 'succeeded' && <RunOutcomes job={job} />}
                  <span className="text-xs text-ghost">{new Date(job.updated_at || job.created_at).toLocaleString()}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {section === 'files' && (
        <div role="tabpanel" id="import-activity-panel-files" aria-labelledby="import-activity-tab-files">
          {current && !error && !batches.length && <p className="text-sm text-dim">No file imports yet.</p>}
          <ul className="divide-y divide-edge border-y border-edge">
            {batches.map((batch) => (
              <li key={batch.id}>
                <a
                  className="flex flex-wrap items-center gap-3 py-3 hover:bg-panel"
                  href={stagedFileReviewUrl(batch.id)}
                >
                  <span className="min-w-0 flex-1 break-words font-medium text-ink">{batch.filename}</span>
                  <span className="text-sm text-dim">
                    {batch.rowCount} rows · {batch.status}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
      {jobId && (
        <SyncJobDetailDrawer
          apiCall={apiCall}
          jobId={jobId}
          initialJob={jobs.find((job) => job.id === jobId)}
          onClose={() => openJob(null)}
          Spinner={Spinner}
        />
      )}
    </FixedPageShell>
  );
}
