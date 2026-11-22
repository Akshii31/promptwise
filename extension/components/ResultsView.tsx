import { UNAVAILABLE } from '@/lib/format';
import type { OptimizationResult } from '@/types/optimization';
import { CopyPromptButton } from './CopyPromptButton';
import { TokenStats } from './TokenStats';
import { ValidationBadge } from './ValidationBadge';

type ResultsViewProps = {
  originalPrompt: string;
  result: OptimizationResult;
  onOptimizeAnother: () => void;
};

/**
 * Reusable result surface. Every metric comes from the service response, so missing
 * numbers render as "Unavailable" instead of a guess.
 */
export function ResultsView({ originalPrompt, result, onOptimizeAnother }: ResultsViewProps) {
  const hasOptimizedPrompt = result.optimizedPrompt.trim().length > 0;

  return (
    <section aria-labelledby="results-heading" className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[11px] font-medium uppercase tracking-[0.14em] text-brand">
            Result
          </p>
          <h1
            id="results-heading"
            className="mt-1 text-lg font-semibold leading-snug tracking-tight"
          >
            Optimized prompt
          </h1>
        </div>
        <ValidationBadge status={result.validationStatus} />
      </div>

      <TokenStats result={result} />

      <section className="rounded-xl border border-line bg-surface p-3">
        <h2 className="text-[11px] font-semibold text-ink-muted">Original prompt</h2>
        <p className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink">
          {originalPrompt}
        </p>
      </section>

      <section className="rounded-xl border border-brand/30 bg-brand-soft p-3">
        <h2 className="text-[11px] font-semibold text-ink-muted">Rewritten prompt</h2>
        {hasOptimizedPrompt ? (
          <p className="mt-1.5 max-h-44 overflow-auto whitespace-pre-wrap break-words text-[12px] leading-relaxed text-ink">
            {result.optimizedPrompt}
          </p>
        ) : (
          <div className="mt-1.5">
            <p className="text-[12px] font-medium text-ink-muted">{UNAVAILABLE}</p>
            <p className="mt-0.5 text-[10px] leading-relaxed text-ink-muted">
              The optimization service did not return a rewritten prompt.
            </p>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-line bg-surface p-3">
        <h2 className="text-[11px] font-semibold text-ink">What changed</h2>
        {result.changeSummary.length > 0 ? (
          <ul className="mt-1.5 space-y-1.5">
            {result.changeSummary.map((change, index) => (
              <li
                key={`${index}-${change}`}
                className="flex gap-2 text-[11px] leading-relaxed text-ink-muted"
              >
                <span
                  aria-hidden="true"
                  className="mt-[6px] h-1 w-1 shrink-0 rounded-full bg-brand"
                />
                <span>{change}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1.5 text-[11px] text-ink-muted">
            No change summary was returned.
          </p>
        )}

        {result.validationIssues.length > 0 ? (
          <div className="mt-2.5 border-t border-line pt-2.5">
            <h3 className="text-[10px] font-semibold uppercase tracking-wide text-ink-muted">
              Validation notes
            </h3>
            <ul className="mt-1 space-y-1">
              {result.validationIssues.map((issue, index) => (
                <li
                  key={`${index}-${issue}`}
                  className="text-[11px] leading-relaxed text-ink-muted"
                >
                  {issue}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </section>

      <div className="flex flex-col gap-1.5">
        <CopyPromptButton text={result.optimizedPrompt} disabled={!hasOptimizedPrompt} />
        <button
          type="button"
          onClick={onOptimizeAnother}
          className="inline-flex h-9 w-full items-center justify-center rounded-xl border border-line bg-surface px-4 text-[12px] font-semibold text-ink transition-colors hover:border-ink-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand"
        >
          Optimize another prompt
        </button>
      </div>
    </section>
  );
}
