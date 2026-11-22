import { useId } from 'react';
import {
  PROMPT_MAX_CHARS,
  clampToMaxCharacters,
  countCharacters,
} from '@/lib/prompt';

type PromptEditorProps = {
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
  error?: string | null;
  disabled?: boolean;
  maxLength?: number;
};

export function PromptEditor({
  value,
  onChange,
  onClear,
  error = null,
  disabled = false,
  maxLength = PROMPT_MAX_CHARS,
}: PromptEditorProps) {
  const fieldId = useId();
  const errorId = `${fieldId}-error`;
  const counterId = `${fieldId}-counter`;

  const characterCount = countCharacters(value);
  const isNearLimit = characterCount >= maxLength * 0.9;

  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={fieldId} className="text-xs font-semibold text-ink">
          Your prompt
        </label>
        <span
          id={counterId}
          className={`text-[11px] tabular-nums ${
            isNearLimit ? 'font-medium text-danger' : 'text-ink-muted'
          }`}
        >
          {characterCount.toLocaleString('en-US')} / {maxLength.toLocaleString('en-US')}
        </span>
      </div>

      <textarea
        id={fieldId}
        value={value}
        rows={4}
        maxLength={maxLength}
        disabled={disabled}
        placeholder="Paste the prompt you want to tighten up…"
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${counterId} ${errorId}` : counterId}
        onChange={(event) => onChange(clampToMaxCharacters(event.target.value, maxLength))}
        className="mt-1.5 w-full resize-y rounded-xl border border-line bg-surface px-3.5 py-3 text-[13px] leading-relaxed text-ink shadow-sm outline-none transition-colors placeholder:text-ink-muted/80 focus:border-brand focus:ring-2 focus:ring-brand/25 disabled:cursor-not-allowed disabled:opacity-60"
      />

      <div className="mt-1.5 flex items-start justify-between gap-3">
        {error ? (
          <p id={errorId} role="alert" className="text-[11px] font-medium leading-relaxed text-danger">
            {error}
          </p>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={onClear}
          disabled={disabled || characterCount === 0}
          className="shrink-0 text-[11px] font-medium text-ink-muted underline-offset-2 transition-colors hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:no-underline"
        >
          Clear
        </button>
      </div>
    </div>
  );
}
