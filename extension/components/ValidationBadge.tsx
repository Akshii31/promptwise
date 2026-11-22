import type { ValidationStatus } from '@/types/optimization';

const VALIDATION_STYLES: Record<
  ValidationStatus,
  { label: string; className: string; dot: string }
> = {
  passed: {
    label: 'Valid',
    className: 'border-success/30 bg-success-soft text-success',
    dot: 'bg-success',
  },
  warnings: {
    label: 'Warnings',
    className: 'border-warning/30 bg-warning-soft text-warning',
    dot: 'bg-warning',
  },
  failed: {
    label: 'Failed',
    className: 'border-danger/30 bg-danger-soft text-danger',
    dot: 'bg-danger',
  },
};

type ValidationBadgeProps = {
  status: ValidationStatus;
};

export function ValidationBadge({ status }: ValidationBadgeProps) {
  const style = VALIDATION_STYLES[status];

  return (
    <span
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${style.className}`}
    >
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${style.dot}`} />
      {style.label}
    </span>
  );
}
