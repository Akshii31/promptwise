import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';

type CopyPromptButtonProps = {
  text: string;
  disabled?: boolean;
  label?: string;
};

export function CopyPromptButton({
  text,
  disabled = false,
  label = 'Copy optimized prompt',
}: CopyPromptButtonProps) {
  const { status, copy } = useCopyToClipboard();
  const isUnavailable = disabled || text.trim().length === 0;

  return (
    <div>
      <button
        type="button"
        onClick={() => void copy(text)}
        disabled={isUnavailable}
        className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-[13px] font-semibold text-brand-contrast shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:opacity-50"
      >
        {status === 'copied' ? (
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4">
            <path
              d="m4.5 10.5 3.5 3.5 7.5-8"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : (
          <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" className="h-4 w-4">
            <rect x="7" y="7" width="9" height="9" rx="1.6" stroke="currentColor" strokeWidth="1.5" />
            <path
              d="M5 13H4.6A1.6 1.6 0 0 1 3 11.4V4.6A1.6 1.6 0 0 1 4.6 3h6.8A1.6 1.6 0 0 1 13 4.6V5"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        )}
        <span>{status === 'copied' ? 'Copied' : label}</span>
      </button>

      {status === 'copied' ? (
        <p role="status" className="mt-1 text-[10px] text-success">
          Copied to clipboard.
        </p>
      ) : null}

      {status === 'error' ? (
        <p role="alert" className="mt-1 text-[10px] leading-relaxed text-danger">
          Copy failed. Select the text and copy it manually.
        </p>
      ) : null}
    </div>
  );
}
