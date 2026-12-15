import { useState } from 'react';
import AdminMergeReviewView from './AdminMergeReviewView';
import McpProposalReview from './McpProposalReview';
import { SectionTabPanel, SectionTabs } from './app/AppPrimitives';

const SECTIONS = [
  { id: 'consolidation', label: 'Consolidation' },
  { id: 'mcp-proposals', label: 'MCP proposals' }
];

export default function LibraryReviewWorkspace({ onOpenProposal, ...reviewProps }) {
  const [section, setSection] = useState(() =>
    new URLSearchParams(window.location.search).get('section') === 'mcp-proposals' ? 'mcp-proposals' : 'consolidation'
  );
  return (
    <div className="flex h-full min-h-0 flex-col">
      <SectionTabs
        tabs={SECTIONS}
        activeId={section}
        onChange={setSection}
        ariaLabel="Review sections"
        idBase="library-review-sections"
        className="mx-4 shrink-0 sm:mx-6"
      />
      <SectionTabPanel activeId={section} tabKey="consolidation" idBase="library-review-sections" className="min-h-0 flex-1" keepMounted>
        <AdminMergeReviewView {...reviewProps} />
      </SectionTabPanel>
      <SectionTabPanel
        activeId={section}
        tabKey="mcp-proposals"
        idBase="library-review-sections"
        className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
      >
        <McpProposalReview apiCall={reviewProps.apiCall} onOpen={onOpenProposal} />
      </SectionTabPanel>
    </div>
  );
}
