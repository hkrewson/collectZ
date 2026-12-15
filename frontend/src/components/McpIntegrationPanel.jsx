import { useState } from 'react';
import { Icons } from './app/AppPrimitives';

export default function McpIntegrationPanel() {
  const serverUrl = new URL('/api/mcp', window.location.origin).href;
  const [copyStatus, setCopyStatus] = useState('');

  const copyServerUrl = async () => {
    try {
      await navigator.clipboard.writeText(serverUrl);
      setCopyStatus('Server URL copied');
    } catch {
      setCopyStatus('Copy unavailable. Select and copy the server URL.');
    }
  };

  return (
    <section aria-labelledby="mcp-setup-title" className="max-w-2xl space-y-4">
      <h2 id="mcp-setup-title" className="text-base font-semibold text-ink">
        Connect an MCP client
      </h2>
      <div className="space-y-1">
        <label htmlFor="mcp-server-url" className="text-sm font-medium text-dim">
          Server URL
        </label>
        <div className="flex items-center gap-2">
          <input id="mcp-server-url" className="input min-w-0 flex-1 font-mono text-sm" value={serverUrl} readOnly />
          <button type="button" className="btn-icon shrink-0" aria-label="Copy server URL" onClick={copyServerUrl}>
            <Icons.Copy />
          </button>
        </div>
        <p role="status" className="text-sm text-dim">
          {copyStatus}
        </p>
      </div>
      <ol className="list-decimal space-y-2 pl-5 text-sm text-dim">
        <li>Add the server URL to a client that supports remote Streamable HTTP.</li>
        <li>Create an MCP token and store it in your client’s credential manager.</li>
        <li>
          Configure the client to send the token in the <code>Authorization</code> header using the Bearer scheme.
        </li>
      </ol>
      <p className="text-sm text-dim">
        <code>mcp:read</code> allows search, inspection, and planning. Add <code>mcp:propose</code> to submit BookOrbit metadata proposals
        for human review.
      </p>
      <div className="flex flex-wrap gap-2">
        <a className="btn-primary btn-sm" href="/profile?setup=mcp">
          Create MCP token
        </a>
        <a className="btn-secondary btn-sm" href="/dashboard?section=review">
          Dashboard Review
        </a>
      </div>
    </section>
  );
}
