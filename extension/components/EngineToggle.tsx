import { useId } from 'react';
import type { Engine } from '@/lib/engine';

type EngineToggleProps = {
  value: Engine;
  onChange: (engine: Engine) => void;
  /** When false, the cloud option is disabled: this build cannot authenticate. */
  cloudAvailable: boolean;
  disabled?: boolean;
};

/**
 * Switches between the hosted service and the offline rule engine.
 *
 * The cloud option stays visible but disabled in a build without configuration, and it
 * carries its own explanation — so the user can see *why* offline is the only option
 * instead of wondering whether the feature exists. Each option owns its hint for the
 * same reason: a single shared line could only ever describe the selected one.
 */
export function EngineToggle({
  value,
  onChange,
  cloudAvailable,
  disabled = false,
}: EngineToggleProps) {
  const hintPrefix = useId();

  const options: Array<{
    id: Engine;
    label: string;
    hint: string;
    enabled: boolean;
  }> = [
    {
      id: 'local',
      label: 'Offline',
      hint: 'Built-in rules. No account, no network, no cost.',
      enabled: true,
    },
    {
      id: 'service',
      label: 'Cloud',
      hint: cloudAvailable
        ? 'Cloud rewrite with an account. Needs a sign-in.'
        : 'Not configured in this build.',
      enabled: cloudAvailable,
    },
  ];

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="text-xs font-semibold text-ink">Engine</legend>

      <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-xl border border-line bg-canvas p-1">
        {options.map((option) => {
          const isSelected = option.id === value;
          const isDisabled = disabled || !option.enabled;
          const hintId = `${hintPrefix}-${option.id}`;

          return (
            <label
              key={option.id}
              className={`rounded-lg px-2 py-1.5 transition-colors focus-within:ring-2 focus-within:ring-brand/40 ${
                isSelected ? 'bg-surface shadow-sm ring-1 ring-line' : ''
              } ${isDisabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'}`}
            >
              <span className="flex items-center justify-center gap-1.5">
                <input
                  type="radio"
                  name="engine"
                  value={option.id}
                  checked={isSelected}
                  disabled={isDisabled}
                  onChange={() => onChange(option.id)}
                  // The hint is a description, not part of the name: otherwise the
                  // accessible name becomes "Cloud Cloud rewrite with an account…".
                  aria-label={option.label}
                  aria-describedby={hintId}
                  className="sr-only"
                />
                <span
                  aria-hidden="true"
                  className={`text-[12px] font-medium ${
                    isSelected ? 'text-ink' : 'text-ink-muted'
                  }`}
                >
                  {option.label}
                </span>
              </span>
              <span
                id={hintId}
                className="mt-0.5 block text-center text-[9px] leading-tight text-ink-muted"
              >
                {option.hint}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
