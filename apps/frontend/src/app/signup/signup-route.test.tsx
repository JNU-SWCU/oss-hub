import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createQueryRoot } from '../../../test-support/render-with-query';
import { SignupRoute } from './signup-route';

const mocks = vi.hoisted(() => {
  const state: { status: 'authenticated' | 'anonymous' } = {
    status: 'authenticated',
  };
  return {
    replace: vi.fn(),
    request: vi.fn(async () => new Response(null, { status: 401 })),
    state,
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
}));

vi.mock('@/features/auth/use-session', () => ({
  useSession: () => ({ status: mocks.state.status, user: null }),
}));

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

let container: HTMLDivElement;
let root: ReturnType<typeof createQueryRoot>;

beforeEach(() => {
  mocks.replace.mockReset();
  mocks.request.mockClear();
  container = document.createElement('div');
  document.body.append(container);
  root = createQueryRoot(container);
  vi.stubGlobal('fetch', mocks.request);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it('sends a signed-in member home instead of showing the expired signup notice', async () => {
  mocks.state.status = 'authenticated';
  await act(async () => root.render(<SignupRoute />));

  expect(mocks.replace).toHaveBeenCalledWith('/dashboard');
  expect(container.textContent).not.toContain('가입 시간이 지났습니다');
  expect(mocks.request).not.toHaveBeenCalled();
});

it('keeps the expired signup notice for a visitor without a session', async () => {
  mocks.state.status = 'anonymous';
  await act(async () => root.render(<SignupRoute />));

  await vi.waitFor(() =>
    expect(container.textContent).toContain('가입 시간이 지났습니다'),
  );
  expect(mocks.replace).not.toHaveBeenCalled();
});
