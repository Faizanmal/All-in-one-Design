import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdvancedAIGenerateDialog } from './AdvancedAIGenerateDialog';
import type { CompiledBrandPolicy } from '@/lib/brand-policy';

const generateLayout = vi.fn();
const toast = vi.fn();

vi.mock('@/lib/design-api', () => ({
  aiAPI: { generateLayout: (...args: unknown[]) => generateLayout(...args) },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));

describe('AI job failure feedback', () => {
  beforeEach(() => {
    generateLayout.mockRejectedValue({
      response: {
        status: 503,
        data: {
          message: 'AI generation could not finish. Retry, or continue editing manually. If it keeps failing, share this trace ID with support.',
          trace_id: 'trace-ai-503',
          retryable: true,
        },
      },
    });
  });
  afterEach(() => vi.clearAllMocks());

  it('announces actionable recovery and the support trace after a provider timeout', async () => {
    render(<AdvancedAIGenerateDialog onGenerate={() => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /AI Generate Professional Design/i }));
    fireEvent.change(await screen.findByLabelText('Your Design Prompt'), { target: { value: 'Editable campaign poster' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Professional Design' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'AI unavailable',
      description: expect.stringContaining('trace-ai-503'),
      variant: 'destructive',
    })));
    expect(toast.mock.calls[0][0].description).toContain('continue editing manually');
    expect(generateLayout).toHaveBeenCalledWith('Editable campaign poster', 'ui_ux', expect.any(Object));
  });

  it('explains a prompt conflict and does not submit it to the AI provider', async () => {
    const policy: CompiledBrandPolicy = { systemId: 'brand-a', lockColors: true, lockTypography: false, requireApproval: false, colors: ['#123456'], fonts: [], errors: [] };
    render(<AdvancedAIGenerateDialog onGenerate={() => undefined} brandPolicy={policy} />);
    fireEvent.click(screen.getByRole('button', { name: /AI Generate Professional Design/i }));
    fireEvent.change(await screen.findByLabelText('Your Design Prompt'), { target: { value: 'Use #FF0000 for the sale banner' } });
    fireEvent.click(screen.getByRole('button', { name: 'Generate Professional Design' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Requested color #FF0000 is outside the locked brand palette');
    expect(screen.getByRole('alert')).toHaveTextContent('Change the prompt or update the brand rules');
    expect(generateLayout).not.toHaveBeenCalled();
  });
});
