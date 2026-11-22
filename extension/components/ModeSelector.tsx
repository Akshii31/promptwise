import { useId } from 'react';
import { OPTIMIZATION_MODE_OPTIONS, getOptimizationModeOption } from '@/lib/prompt';
import type { OptimizationMode } from '@/types/optimization';

type ModeSelectorProps = {
  value: OptimizationMode;
  onChange: (value: OptimizationMode) => void;
  disabled?: boolean;
};

export function ModeSelector({ value, onChange, disabled = false }: ModeSelectorProps) {
  const groupName = useId();
  const selectedMode = getOptimizationModeOption(value);

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="text-xs font-semibold text-ink">Optimization mode</legend>

      <div className="mt-1.5 grid grid-cols-3 gap-1 rounded-xl border border-line bg-canvas p-1">
        {OPTIMIZATION_MODE_OPTIONS.map((option) => {
          const isSelected = option.id === value;

          return (
            <label
              key={option.id}
              className={`cursor-pointer rounded-lg px-2 py-1.5 text-center text-[12px] font-medium transition-colors focus-within:ring-2 focus-within:ring-brand/40 ${
                isSelected
                  ? 'bg-surface text-ink shadow-sm ring-1 ring-line'
                  : 'text-ink-muted hover:text-ink'
              } ${disabled ? 'cursor-not-allowed opacity-60' : ''}`}
            >
              <input
                type="radio"
                name={groupName}
                value={option.id}
                checked={isSelected}
                disabled={disabled}
                onChange={() => onChange(option.id)}
                className="sr-only"
              />
              {option.label}
            </label>
          );
        })}
      </div>

      <p className="mt-1.5 min-h-[2.25rem] text-[11px] leading-relaxed text-ink-muted">
        {selectedMode.description}
      </p>
    </fieldset>
  );
}
