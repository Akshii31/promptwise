type BrandMarkProps = {
  className?: string;
};

/**
 * PromptWise brand mark: a "spark" glyph on a rounded brand tile.
 * Inline SVG so no remote assets or extra network requests are needed.
 */
export function BrandMark({ className = 'h-8 w-8' }: BrandMarkProps) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-[10px] bg-brand text-brand-contrast ${className}`}
      aria-hidden="true"
    >
      <svg viewBox="0 0 24 24" fill="none" className="h-[60%] w-[60%]">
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
    </span>
  );
}
