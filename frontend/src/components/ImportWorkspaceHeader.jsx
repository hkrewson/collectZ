import { useEffect } from 'react';
import { SectionTabs, UtilityPageHeader } from './app/AppPrimitives';

let pendingFocusSection = null;

export const IMPORT_WORKSPACE_SECTIONS = [
  { id: 'files', label: 'File import', tab: 'library-import' },
  { id: 'review', label: 'Needs review', tab: 'library-import-review' },
  { id: 'activity', label: 'Activity', tab: 'library-import-activity' }
];

export function importWorkspaceTab(section) {
  return IMPORT_WORKSPACE_SECTIONS.find((entry) => entry.id === section)?.tab || 'library-import';
}

export default function ImportWorkspaceHeader({ activeSection, compact, onNavigate, actions, children }) {
  useEffect(() => {
    if (pendingFocusSection !== activeSection) return;
    pendingFocusSection = null;
    window.requestAnimationFrame(() => {
      document.getElementById(`import-workspace-tabs-tab-${activeSection}`)?.focus();
    });
  }, [activeSection]);

  const navigate = (section) => {
    pendingFocusSection = section;
    onNavigate?.(importWorkspaceTab(section));
  };

  return (
    <UtilityPageHeader
      title="Import"
      compact={compact}
      actions={actions}
      controls={
        <div className="space-y-2">
          <SectionTabs
            tabs={IMPORT_WORKSPACE_SECTIONS}
            activeId={activeSection}
            onChange={navigate}
            ariaLabel="Import workspace"
            idBase="import-workspace-tabs"
            showDivider={false}
            listClassName="gap-5"
            buttonClassName="py-1.5 text-xs sm:text-sm"
            activeClassName="border-accent text-white"
            inactiveClassName="border-transparent text-ghost hover:text-white"
          />
          {children}
        </div>
      }
    />
  );
}
