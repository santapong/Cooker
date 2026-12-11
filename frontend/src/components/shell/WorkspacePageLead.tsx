import { useLayoutEffect, type ReactNode } from 'react';
import { usePageHeading } from '../../hooks/usePageHeading';
import './workspace-entry.css';

export default function WorkspacePageLead({ title, description, children }: { title: string; description: string; children?: ReactNode }) {
  const heading = usePageHeading();
  useLayoutEffect(() => {
    // The shell's main scroller survives navigation between workspace pages.
    // Reset on entry only. A fragment keeps its own scroll destination.
    const main = heading.current?.closest('.shell-main');
    if (main && !window.location.hash) main.scrollTop = 0;
  }, [heading]);
  return (
    <header className="workspace-entry-lead">
      <div>
        <h1 ref={heading} tabIndex={-1}>{title}</h1>
        <p>{description}</p>
      </div>
      {children && <div className="workspace-entry-actions">{children}</div>}
    </header>
  );
}
