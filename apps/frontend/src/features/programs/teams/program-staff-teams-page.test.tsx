import { act } from 'react';
import { renderWithQuery } from '../../../../test-support/render-with-query';
type Root = Awaited<ReturnType<typeof renderWithQuery>>;
import {
  listNavigation,
  useTestSearchParams,
} from '../../../../test-support/list-screen-root';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api-client';
import { ProgramStaffTeamsPage } from './program-staff-teams-page';
import { APPLICATION_STATUS_LABELS } from '../applications/application-presentation';
import type { ApplicationStatus } from '../program-contract';
import type {
  TeamManagementListItem,
  TeamManagementListPage,
} from '../applications/dto';

vi.mock('next/navigation', () => ({
  useSearchParams: useTestSearchParams,
  useRouter: () => listNavigation,
  usePathname: () => '/programs/program-1/teams',
}));

Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', {
  configurable: true,
  value: true,
});

const {
  listTeamManagementApplicationsMock,
  decideApplicationMock,
  getApplicationDetailMock,
} = vi.hoisted(() => ({
  listTeamManagementApplicationsMock: vi.fn(),
  decideApplicationMock: vi.fn(),
  getApplicationDetailMock: vi.fn(),
}));

vi.mock('../applications/api', () => ({
  listTeamManagementApplications: listTeamManagementApplicationsMock,
  decideApplication: decideApplicationMock,
  getApplicationDetail: getApplicationDetailMock,
}));

const PROGRAM_ID = 'program-1';

function item(
  id: string,
  status: ApplicationStatus,
  overrides: Partial<TeamManagementListItem> = {},
): TeamManagementListItem {
  return {
    id,
    teamMinSize: 2,
    teamMaxSize: 4,
    status,
    submittedAt: '2026-08-05T05:32:00.000Z',
    applicant: {
      name: '합성 신청자',
      nickname: `applicant-${id}`,
    },
    team: {
      id: `${id}-team`,
      name: `합성 팀 ${id}`,
      memberCount: 2,
      members: [
        { name: '가나다', nickname: 'login-a' },
        { name: null, nickname: 'login-b' },
      ],
    },
    ...overrides,
  };
}

function page(
  items: readonly TeamManagementListItem[],
  overrides: Partial<TeamManagementListPage> = {},
): TeamManagementListPage {
  return {
    items,
    totalItems: items.length,
    totalPages: 1,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;

async function mount() {
  await act(async () => {
    root.render(<ProgramStaffTeamsPage programId={PROGRAM_ID} />);
  });
}

function statusSelects(): HTMLSelectElement[] {
  return [...container.querySelectorAll<HTMLSelectElement>('tbody select')];
}

beforeEach(async () => {
  root = await renderWithQuery(null);
  container = root.container;
  listTeamManagementApplicationsMock.mockResolvedValue(
    page([item('a', 'SUBMITTED')]),
  );
  decideApplicationMock.mockResolvedValue({});
  getApplicationDetailMock.mockResolvedValue({ id: 'a' });
});

afterEach(async () => {
  await root.unmount();
  container.remove();
  vi.clearAllMocks();
});

describe('ProgramStaffTeamsPage — 서버가 주는 순서와 페이지', () => {
  it('주소의 검색 필터 페이지를 첫 요청부터 복원한다', async () => {
    listNavigation.search = 'search=x&filter=APPROVED&page=2';
    await mount();
    expect(listTeamManagementApplicationsMock).toHaveBeenCalledExactlyOnceWith(
      PROGRAM_ID,
      { search: 'x', status: 'APPROVED', page: 2, pageSize: 20 },
    );
    expect(
      container.querySelector<HTMLInputElement>('input[aria-label="팀 검색"]')
        ?.value,
    ).toBe('x');
  });

  it('팀 상세 링크에 운영 화면 선택을 유지한다', async () => {
    await mount();

    const link = [...container.querySelectorAll('a')].find((candidate) =>
      candidate.textContent?.includes('합성 팀 a'),
    );
    expect(link?.getAttribute('href')).toBe('/programs/program-1/teams/a-team');
  });

  it('lean projection 을 서버 페이지네이션으로 한 번만 읽는다', async () => {
    await mount();

    expect(listTeamManagementApplicationsMock).toHaveBeenCalledTimes(1);
    expect(listTeamManagementApplicationsMock).toHaveBeenCalledWith(
      PROGRAM_ID,
      { page: 1, pageSize: 20, search: '', status: 'all' },
    );
  });

  it('서버가 준 순서를 그대로 렌더한다 — 클라이언트가 다시 정렬하지 않는다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([
        item('b', 'SUBMITTED', {
          team: {
            id: 'team-b',
            name: '나중에 낸 팀',
            memberCount: 1,
            members: [{ name: '나', nickname: 'n' }],
          },
        }),
        item('a', 'APPROVED', {
          team: {
            id: 'team-a',
            name: '먼저 낸 팀',
            memberCount: 1,
            members: [{ name: '가', nickname: 'g' }],
          },
        }),
      ]),
    );

    await mount();

    const text = container.textContent ?? '';
    expect(text.indexOf('나중에 낸 팀')).toBeLessThan(
      text.indexOf('먼저 낸 팀'),
    );
  });

  it('「신청 없음」 칩이 없다 — 팀은 신청이 만들므로 그 상태가 생기지 않는다', async () => {
    await mount();

    expect(container.textContent).not.toContain('신청 없음');
  });

  it('저장소 어휘를 그리지 않는다', async () => {
    await mount();

    for (const forbidden of ['저장소', '발급', '프로비저닝']) {
      expect(container.textContent).not.toContain(forbidden);
    }
  });

  it('「일부만 불러왔습니다」 잘림 안내가 없다 — 더 이상 전량 수집하지 않는다', async () => {
    await mount();

    expect(container.textContent).not.toContain('일부만');
  });
});

describe('ProgramStaffTeamsPage — 상태 드롭다운(AC-14)', () => {
  it.each(['SUBMITTED', 'APPROVED', 'REJECTED'] as const)(
    '%s 에서도 세 옵션이 전부 활성이다',
    async (status) => {
      listTeamManagementApplicationsMock.mockResolvedValue(
        page([item('a', status)]),
      );

      await mount();

      const select = statusSelects()[0];
      expect(select?.value).toBe(status);
      const options = [...(select?.options ?? [])];
      expect(options.map((option) => option.value)).toEqual([
        'SUBMITTED',
        'APPROVED',
        'REJECTED',
      ]);
      expect(options.every((option) => !option.disabled)).toBe(true);
      expect(select?.disabled).toBe(false);
    },
  );
  it('현재 상태를 드롭다운 하나로만 보여 주고 배지를 따로 두지 않는다', async () => {
    await mount();

    const select = statusSelects()[0];
    expect(select?.value).toBe('SUBMITTED');
    expect(select?.getAttribute('data-variant')).toBe('pending');
    expect(select?.className).toContain('bg-status-pending-bg');

    expect(select?.className).toContain('h-control');
    expect(
      container.querySelectorAll('[data-slot="status-badge"]').length,
    ).toBe(0);
    expect(statusSelects()).toHaveLength(1);
  });

  it('승인으로 바꾸면 판정하고 그 행을 다시 읽는다', async () => {
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      if (select) {
        select.value = 'APPROVED';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(decideApplicationMock).toHaveBeenCalledWith('a', {
      action: 'APPROVE',
    });

    expect(getApplicationDetailMock).toHaveBeenCalledWith('a');
  });

  it('검토대기로 되돌리면 REVERT 로 보낸다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([item('a', 'APPROVED')]),
    );
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      if (select) {
        select.value = 'SUBMITTED';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(decideApplicationMock).toHaveBeenCalledWith('a', {
      action: 'REVERT',
    });
  });

  it('반려는 사유 없이 바로 보내지 않고 확인창을 연다', async () => {
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      if (select) {
        select.value = 'REJECTED';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(decideApplicationMock).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      APPLICATION_STATUS_LABELS.REJECTED,
    );
  });

  it('같은 상태를 다시 고르면 아무 요청도 보내지 않는다', async () => {
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      if (select) {
        select.value = 'SUBMITTED';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(decideApplicationMock).not.toHaveBeenCalled();
  });
});

describe('ProgramStaffTeamsPage — 재조회 4분기(AC-16)', () => {
  it('수락 인원이 부족한 신청은 진행 인원과 승인 거부 이유를 보여 준다', async () => {
    const underMinimum = item('a', 'SUBMITTED', {
      team: {
        id: 'a-team',
        name: '합성 팀',
        memberCount: 1,
        members: [{ name: '합성 학생', nickname: 'student' }],
      },
    });
    listTeamManagementApplicationsMock.mockResolvedValue(page([underMinimum]));
    getApplicationDetailMock.mockResolvedValue(underMinimum);
    decideApplicationMock.mockRejectedValue(
      new ApiError({
        type: 'about:blank',
        title: '승인 거부',
        status: 422,
        detail: '최소 인원 미달',
        instance: '/applications/a',
        code: 'APP_019',
      }),
    );
    await mount();
    expect(container.querySelector('data')?.value).toBe('1');
    expect(container.textContent).toContain('최소 2명 · 1명 부족');
    const select = statusSelects()[0];
    if (!select) throw new Error('신청 상태 선택이 없습니다.');
    await act(async () => {
      select.value = 'APPROVED';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(container.textContent).toContain(
      '초대한 팀원이 수락한 뒤 다시 승인해 주세요.',
    );
    expect(statusSelects()[0]?.value).toBe('SUBMITTED');
  });

  it('자기 팀 승인이 거절되면 다른 교직원이나 운영자에게 검토를 요청하도록 안내한다', async () => {
    decideApplicationMock.mockRejectedValue(
      new ApiError({
        type: 'about:blank',
        title: 'Forbidden',
        status: 403,
        detail: 'Synthetic own-team decision denial',
        instance: '/applications/a/decision',
        code: 'APP_029',
      }),
    );
    getApplicationDetailMock.mockResolvedValue(item('a', 'SUBMITTED'));
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      if (select) {
        select.value = 'APPROVED';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(container.textContent).toContain(
      '다른 교직원이나 운영자에게 검토를 요청해 주세요.',
    );
    expect(container.textContent).not.toContain('다시 시도해 주세요.');
    expect(getApplicationDetailMock).toHaveBeenCalledWith('a');
    expect(statusSelects()[0]?.value).toBe('SUBMITTED');
  });

  it('재조회가 실패하면 확인 불가를 알리고 그 행의 다음 판정을 막는다', async () => {
    getApplicationDetailMock.mockRejectedValue(new TypeError('network'));
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      if (select) {
        select.value = 'APPROVED';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(container.textContent).toContain('확인하지 못했습니다');
    expect(statusSelects()[0]?.disabled).toBe(true);
  });

  it('판정이 실패해도 재조회가 성공하면 행을 막지 않는다', async () => {
    decideApplicationMock.mockRejectedValue(new TypeError('network'));
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      if (select) {
        select.value = 'APPROVED';
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    expect(getApplicationDetailMock).toHaveBeenCalled();
    expect(statusSelects()[0]?.disabled).toBe(false);
  });
});

describe('ProgramStaffTeamsPage — 팀원 수 칸', () => {
  function team(
    memberCount: number,
    overrides: Partial<TeamManagementListItem> = {},
  ): TeamManagementListItem {
    return item('a', 'SUBMITTED', {
      team: {
        id: 'a-team',
        name: '합성 팀',
        memberCount,
        members: [{ name: '합성 학생', nickname: 'student' }],
      },
      ...overrides,
    });
  }

  it.each([2, 3])(
    'shows configured minimum %i even when satisfied',
    async (minimum) => {
      listTeamManagementApplicationsMock.mockResolvedValue(
        page([team(3, { teamMinSize: minimum })]),
      );
      await mount();
      expect(
        container.querySelector<HTMLDataElement>('summary data')?.value,
      ).toBe('3');
      expect(
        container.querySelector<HTMLDataElement>('[data-limit="minimum"]')
          ?.value,
      ).toBe(String(minimum));
      expect(
        container.querySelector<HTMLDataElement>('[data-limit="maximum"]')
          ?.value,
      ).toBe('4');
      expect(container.querySelector('[data-missing-members]')).toBeNull();
    },
  );

  it('정원을 채운 팀은 정원과 함께 보여 주고 부족 경고는 없다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(page([team(4)]));
    await mount();

    expect(container.querySelector('data')?.value).toBe('4');
    expect(
      container.querySelector<HTMLDataElement>('[data-limit="minimum"]')?.value,
    ).toBe('2');
    expect(
      container.querySelector<HTMLDataElement>('[data-limit="maximum"]')?.value,
    ).toBe('4');
    expect(container.textContent).not.toContain('부족');
  });

  it('최대 인원이 없는 프로그램은 팀원 수만 보여 준다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([team(2, { teamMaxSize: undefined })]),
    );
    await mount();

    expect(container.querySelector('data')?.value).toBe('2');
    expect(container.querySelector('[data-limit="maximum"]')).toBeNull();
  });

  it('혼자 참여하는 프로그램은 수락한 인원만 보여 준다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([team(1, { teamMinSize: 1, teamMaxSize: 1 })]),
    );
    await mount();

    expect(container.querySelector('data')?.value).toBe('1');
    expect(container.textContent).not.toContain('부족');
  });

  it('최소 인원 미달은 색만이 아니라 아이콘과 문구로 알린다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([team(1, { teamMinSize: 3 })]),
    );
    await mount();

    const warning = [...container.querySelectorAll('span')].find(
      (node) => node.textContent === '최소 3명 · 2명 부족',
    );
    expect(warning).toBeDefined();
    expect(warning?.querySelector('svg')).not.toBeNull();
  });
});

describe('ProgramStaffTeamsPage — 빈 화면과 실패', () => {
  it('조건 없이 비면 아직 신청이 없다고 말한다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(page([]));
    await mount();

    expect(container.textContent).toContain('아직 신청한 팀이 없습니다');
  });

  it('불러오기에 실패하면 다시 시도할 것을 준다', async () => {
    listTeamManagementApplicationsMock.mockRejectedValue(
      new TypeError('network'),
    );
    await mount();

    expect(container.textContent).toContain('불러오지 못했습니다');
    expect(container.textContent).toContain('다시 시도');
  });
});

describe('ProgramStaffTeamsPage — 확인 창이 말하는 것과 보내는 것', () => {
  it('반려된 신청을 승인하면 승인 확인 창이 뜬다 — 반려 창이 아니다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([item('a', 'REJECTED')]),
    );
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      select.value = 'APPROVED';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const dialog = document.querySelector('[role="alertdialog"]');
    const labels = Array.from(
      dialog?.querySelectorAll('button') ?? [],
      (button) => button.textContent?.trim(),
    );
    expect(dialog?.textContent).toContain('신청 승인');
    expect(labels).toContain('승인');
    expect(labels).not.toContain('반려');

    expect(dialog?.textContent).toContain('반려 사유는 지워집니다');
  });

  it('반려를 고르면 반려 확인 창이 뜬다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([item('a', 'SUBMITTED')]),
    );
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      select.value = 'REJECTED';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const dialog = document.querySelector('[role="alertdialog"]');
    const labels = Array.from(
      dialog?.querySelectorAll('button') ?? [],
      (button) => button.textContent?.trim(),
    );
    expect(dialog?.textContent).toContain('신청 반려');
    expect(labels).toContain('반려');
    expect(labels).not.toContain('승인');
  });

  it('확인 창이 보내는 판정은 창이 말한 것과 같다', async () => {
    listTeamManagementApplicationsMock.mockResolvedValue(
      page([item('a', 'REJECTED')]),
    );
    await mount();

    const select = statusSelects()[0];
    await act(async () => {
      select.value = 'APPROVED';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const confirm = [
      ...document.querySelectorAll('[role="alertdialog"] button'),
    ].find((button) => button.textContent?.trim() === '승인');
    await act(async () => (confirm as HTMLButtonElement).click());

    expect(decideApplicationMock).toHaveBeenCalledWith('a', {
      action: 'APPROVE',
    });
  });
});
