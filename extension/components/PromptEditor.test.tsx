import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PromptEditor } from '@/components/PromptEditor';
import { PROMPT_MAX_CHARS } from '@/lib/prompt';

type HarnessProps = {
  initialValue?: string;
  error?: string | null;
  disabled?: boolean;
  maxLength?: number;
};

function EditorHarness({
  initialValue = '',
  error = null,
  disabled = false,
  maxLength,
}: HarnessProps) {
  const [value, setValue] = useState(initialValue);

  return (
    <PromptEditor
      value={value}
      onChange={setValue}
      onClear={() => setValue('')}
      error={error}
      disabled={disabled}
      maxLength={maxLength}
    />
  );
}

describe('PromptEditor', () => {
  it('updates the character counter as the user types', async () => {
    const user = userEvent.setup();
    render(<EditorHarness />);

    const textarea = screen.getByLabelText('Your prompt');
    expect(screen.getByText(`0 / ${PROMPT_MAX_CHARS.toLocaleString('en-US')}`)).toBeInTheDocument();

    await user.type(textarea, 'Write a haiku');
    expect(
      screen.getByText(`13 / ${PROMPT_MAX_CHARS.toLocaleString('en-US')}`),
    ).toBeInTheDocument();
  });

  it('clamps input to the configured limit', () => {
    render(<EditorHarness maxLength={10} />);

    const textarea = screen.getByLabelText('Your prompt');
    fireEvent.change(textarea, { target: { value: '0123456789abcdef' } });

    expect(textarea).toHaveValue('0123456789');
    expect(screen.getByText('10 / 10')).toBeInTheDocument();
  });

  it('clears the prompt and disables Clear when the editor is empty', async () => {
    const user = userEvent.setup();
    render(<EditorHarness />);

    const clearButton = screen.getByRole('button', { name: 'Clear' });
    expect(clearButton).toBeDisabled();

    await user.type(screen.getByLabelText('Your prompt'), 'Some prompt');
    expect(clearButton).toBeEnabled();

    await user.click(clearButton);
    expect(screen.getByLabelText('Your prompt')).toHaveValue('');
    expect(clearButton).toBeDisabled();
  });

  it('announces a validation error and links it to the textarea', () => {
    render(<EditorHarness error="Enter a prompt to optimize." />);

    const textarea = screen.getByLabelText('Your prompt');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a prompt to optimize.');
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    expect(textarea).toHaveAccessibleDescription(/Enter a prompt to optimize\./);
  });

  it('disables the textarea and Clear control when disabled', () => {
    render(<EditorHarness initialValue="Existing prompt" disabled />);

    expect(screen.getByLabelText('Your prompt')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Clear' })).toBeDisabled();
  });

  it('calls onChange with the raw typed value', () => {
    const onChange = vi.fn();
    render(
      <PromptEditor value="" onChange={onChange} onClear={vi.fn()} />,
    );

    fireEvent.change(screen.getByLabelText('Your prompt'), {
      target: { value: 'Hello' },
    });

    expect(onChange).toHaveBeenCalledWith('Hello');
  });
});
