import { useState } from 'react';
import { canOpenSidePanel, openSidePanel } from '@/services/sidePanel';

/**
 * Renders only where the browser exposes the side panel API, so other browsers never
 * see a dead control. Opening it carries no prompt data.
 */
export function OpenSidePanelButton() {
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!canOpenSidePanel()) return null;

  const handleClick = async () => {
    const result = await openSidePanel();
    if (result.ok) {
      setError(null);
      setOpened(true);
      return;
    }
    setError(result.message);
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => void handleClick()}
        aria-label="Open PromptWise in the side panel"
        className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2 py-1.5 text-[11px] font-medium text-ink-muted transition-colors hover:border-ink-muted/50 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
      >
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-3.5 w-3.5">
          <rect x="2.5" y="3.5" width="15" height="13" rx="2" stroke="currentColor" strokeWidth="1.5" />
          <path d="M12.5 3.5v13" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        {opened ? 'Panel opened' : 'Side panel'}
      </button>
      {error ? (
        <p role="alert" className="max-w-[13rem] text-right text-[10px] leading-relaxed text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
