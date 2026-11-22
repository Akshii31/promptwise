type OptimizeButtonProps = {
  onClick: () => void;
  disabled: boolean;
  loading: boolean;
};

export function OptimizeButton({ onClick, disabled, loading }: OptimizeButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-brand px-4 text-[13px] font-semibold text-brand-contrast shadow-sm transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:opacity-50"
    >
      {loading ? (
        <>
          <span
            aria-hidden="true"
            className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent"
          />
          <span>Optimizing…</span>
        </>
      ) : (
        <>
          <svg
            viewBox="0 0 24 24"
            fill="none"
            aria-hidden="true"
            className="h-4 w-4"
          >
            <path
              d="M10.5 2.5 12 7l4.5 1.5L12 10l-1.5 4.5L9 10 4.5 8.5 9 7l1.5-4.5Z"
              fill="currentColor"
            />
            <path
              d="M17 14l.9 2.1L20 17l-2.1.9L17 20l-.9-2.1L14 17l2.1-.9L17 14Z"
              fill="currentColor"
              opacity="0.75"
            />
          </svg>
          <span>Optimize prompt</span>
        </>
      )}
    </button>
  );
}
