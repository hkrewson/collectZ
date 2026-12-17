import { useState } from 'react';
import AdminMergeReviewView from './AdminMergeReviewView';
import ComicVineIdentityReview from './ComicVineIdentityReview';
import BookOrbitComicLinkReview from './BookOrbitComicLinkReview';
import McpProposalReview from './McpProposalReview';
import { SectionTabPanel, SectionTabs } from './app/AppPrimitives';

const SECTIONS = [
  { id: 'consolidation', label: 'Consolidation' },
  { id: 'mcp-proposals', label: 'MCP proposals' },
  { id: 'bookorbit-links', label: 'BookOrbit comic links' },
  { id: 'comicvine-identities', label: 'Comic Vine identities' }
];

export default function LibraryReviewWorkspace({ onOpenProposal, ...reviewProps }) {
  const [section, setSection] = useState(() => {
    const requestedSection = new URLSearchParams(window.location.search).get('section');
    return SECTIONS.some(({ id }) => id === requestedSection) ? requestedSection : 'consolidation';
  });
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
      <SectionTabPanel
        activeId={section}
        tabKey="bookorbit-links"
        idBase="library-review-sections"
        className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
      >
        <BookOrbitComicLinkReview apiCall={reviewProps.apiCall} />
      </SectionTabPanel>
      <SectionTabPanel
        activeId={section}
        tabKey="comicvine-identities"
        idBase="library-review-sections"
        className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6"
      >
        <ComicVineIdentityReview apiCall={reviewProps.apiCall} onOpen={(mediaId) => onOpenProposal({ mediaId, mediaType: 'comic_book' })} />
      </SectionTabPanel>
    </div>
  );
}
