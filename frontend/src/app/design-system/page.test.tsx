import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import DesignSystemPage from './page';

describe('design system token catalog', () => {
  it('shows the canonical primary brand token in the editable color catalog', () => {
    render(<DesignSystemPage />);
    expect(screen.getByText('primary-500')).toBeInTheDocument();
    expect(screen.getByText('#2b6cee')).toBeInTheDocument();
  });
});
