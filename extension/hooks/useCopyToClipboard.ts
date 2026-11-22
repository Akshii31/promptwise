import { useCallback, useEffect, useRef, useState } from 'react';

export type CopyStatus = 'idle' | 'copied' | 'error';

/**
 * Copies text through the Clipboard API and resets the confirmation after a moment.
 * A failure is surfaced instead of pretending the copy worked.
 */
export function useCopyToClipboard(resetAfterMs = 2400) {
  const [status, setStatus] = useState<CopyStatus>('idle');
  const resetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetTimer.current !== null) {
      clearTimeout(resetTimer.current);
      resetTimer.current = null;
    }
  }, []);

  useEffect(() => clearResetTimer, [clearResetTimer]);

  const copy = useCallback(
    async (text: string) => {
      clearResetTimer();

      try {
        await navigator.clipboard.writeText(text);
      } catch {
        setStatus('error');
        return;
      }

      setStatus('copied');
      resetTimer.current = setTimeout(() => setStatus('idle'), resetAfterMs);
    },
    [clearResetTimer, resetAfterMs],
  );

  return { status, copy };
}
