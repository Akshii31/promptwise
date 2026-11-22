import { useId } from 'react';
import { TARGET_MODEL_OPTIONS, getTargetModelOption } from '@/lib/prompt';
import type { TargetModel } from '@/types/optimization';

type ModelSelectorProps = {
  value: TargetModel;
  onChange: (value: TargetModel) => void;
  disabled?: boolean;
};

export function ModelSelector({ value, onChange, disabled = false }: ModelSelectorProps) {
  const groupName = useId();
  const selectedModel = getTargetModelOption(value);

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="text-xs font-semibold text-ink">Target model</legend>

      <div className="mt-1.5 grid grid-cols-2 gap-1.5">
        {TARGET_MODEL_OPTIONS.map((option) => {
          const isSelected = option.id === value;

          return (
            <label
              key={option.id}
              className={`flex cursor-pointer flex-col rounded-lg border px-2.5 py-1.5 transition-colors focus-within:ring-2 focus-within:ring-brand/40 ${
                isSelected
                  ? 'border-brand bg-brand-soft'
                  : 'border-line bg-surface hover:border-ink-muted/50'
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
              <span className="text-[12px] font-medium leading-tight text-ink">
                {option.label}
              </span>
              <span className="text-[10px] leading-tight text-ink-muted">{option.vendor}</span>
            </label>
          );
        })}
      </div>

      <p className="sr-only" aria-live="polite">
        Selected model: {selectedModel.label} ({selectedModel.vendor})
      </p>
    </fieldset>
  );
}
