import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '../../../../test-support/render-with-query';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

import { ConsentFlow } from './consent-flow';

function renderFlow(): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={createTestQueryClient()}>
      <ConsentFlow onCompleted={() => {}} />
    </QueryClientProvider>,
  );
}

describe('ConsentFlow', () => {
  it('화면 전체를 덮는 모달로 감싸지 않는다', () => {
    const html = renderFlow();

    expect(html).not.toContain('aria-modal');
    expect(html).not.toContain('role="dialog"');
  });
});
