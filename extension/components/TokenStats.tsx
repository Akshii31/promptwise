import { UNAVAILABLE, formatPercent, formatTokenCount } from '@/lib/format';
import type { OptimizationResult, TokenCountMethod } from '@/types/optimization';

type TokenStatsProps = {
  result: OptimizationResult;
};

const METHOD_NOTES: Record<TokenCountMethod, string> = {
  provider_reported: 'Token counts reported by the selected provider.',
  estimated: 'Token counts are estimates, not provider-reported totals.',
};

export function TokenStats({ result }: TokenStatsProps) {
  const stats = [
    { label: 'Original', value: formatTokenCount(result.originalTokenCount) },
    { label: 'Optimized', value: formatTokenCount(result.optimizedTokenCount) },
    { label: 'Saved', value: formatTokenCount(result.tokensSaved) },
    { label: 'Reduction', value: formatPercent(result.reductionPercent) },
  ];

  const isFallback = result.fallbackUsed === true;

  const note = isFallback
    ? 'Your prompt was returned unchanged, so nothing was saved.'
    : result.tokenCountMethod
      ? METHOD_NOTES[result.tokenCountMethod]
      : `${UNAVAILABLE}: there is no reliable counter for this target model, so no figure is shown.`;

  return (
    <div>
      <dl className="grid grid-cols-4 gap-1.5">
        {stats.map((stat) => {
          const isUnavailable = stat.value === UNAVAILABLE;

          return (
            <div
              key={stat.label}
              className="rounded-lg border border-line bg-surface px-2 py-1.5"
            >
              <dt className="text-[10px] font-medium uppercase tracking-wide text-ink-muted">
                {stat.label}
              </dt>
              <dd
                className={`mt-0.5 tabular-nums ${
                  isUnavailable
                    ? 'text-[10px] font-medium leading-tight text-ink-muted'
                    : 'text-sm font-semibold leading-tight text-ink'
                }`}
              >
                {stat.value}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="mt-1.5 text-[10px] leading-relaxed text-ink-muted">{note}</p>
    </div>
  );
}
