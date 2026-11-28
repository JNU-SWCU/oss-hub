import { renderToStaticMarkup as renderMarkup } from 'react-dom/server';
import { QueryClientProvider } from '@tanstack/react-query';
import { createTestQueryClient } from '../../../../test-support/render-with-query';
function renderToStaticMarkup(element: React.ReactNode) {
  return renderMarkup(
    <QueryClientProvider client={createTestQueryClient()}>
      {element}
    </QueryClientProvider>,
  );
}
import { describe, expect, it } from 'vitest';
import { OTHER_DEPARTMENT } from '@/lib/departments';
import {
  PROFILE_DEPARTMENT_MAX_LENGTH,
  PROFILE_NAME_MAX_LENGTH,
} from '@/lib/profile/profile-state';
import { SettingsForm, SettingsSkeleton } from './components/settings-form';
import {
  notificationUnavailableMessage,
  validateSettingsForm,
} from './settings-state';
import type { UserParticipation } from '@/lib/user-participation';
import type { ProfileRole } from '@/lib/profile/profile-requirements';
import type { SettingsFormValues } from './types';

const noOp = () => undefined;
const TEN_DIGIT_PHONE = '1'.repeat(10);
const PARTICIPATIONS: readonly UserParticipation[] = [
  {
    programId: 'program-1',
    programName: '합성 오픈소스 프로그램',
    teamName: '합성 팀',
    isLeader: true,
  },
  {
    programId: 'program/2',
    programName: '두 번째 프로그램',
    teamName: '혼자 하는 팀',
    isLeader: false,
  },
];

function values(
  overrides: Partial<SettingsFormValues> = {},
): SettingsFormValues {
  return {
    name: '합성 사용자',
    studentId: '1'.repeat(6),
    savedStudentId: '1'.repeat(6),
    staffNumber: 'STAFF-42',
    phone: TEN_DIGIT_PHONE,
    departmentOption: '인공지능학부',
    otherDepartment: '',
    notificationEmail: 'user@example.com',
    notifyEnabled: true,
    ...overrides,
  };
}

function renderForm(
  formValues: SettingsFormValues,
  options: {
    readonly role?: ProfileRole | null;
    readonly showValidationErrors?: boolean;
    readonly isSubmitting?: boolean;
    readonly submitError?: string | null;
    readonly toastMessage?: string | null;
    readonly notificationAvailable?: boolean;
    readonly isRetryingNotification?: boolean;
    readonly participations?: readonly UserParticipation[];
  } = {},
) {
  const notificationAvailable = options.notificationAvailable ?? true;
  const role = options.role ?? 'STUDENT';
  const memberKind = role === 'ADMIN' ? null : role;
  return renderToStaticMarkup(
    <SettingsForm
      memberKind={memberKind}
      hasAdminAccess={role === 'ADMIN'}
      participations={options.participations ?? []}
      values={formValues}
      errors={validateSettingsForm(formValues, notificationAvailable, role)}
      showValidationErrors={options.showValidationErrors ?? false}
      notificationLoad={
        notificationAvailable
          ? { kind: 'ready' }
          : {
              kind: 'unavailable',
              message: notificationUnavailableMessage('forbidden'),
            }
      }
      isRetryingNotification={options.isRetryingNotification ?? false}
      isSubmitting={options.isSubmitting ?? false}
      submitError={options.submitError ?? null}
      toastMessage={options.toastMessage ?? null}
      onChange={noOp}
      onRetryNotification={noOp}
      onSubmit={noOp}
    />,
  );
}

describe('settings form — 참여 프로그램', () => {
  it('프로그램을 개요 주소로 잉고 팀 이름과 팀장 여부를 결들인다', () => {
    const html = renderForm(values(), {
      role: 'STUDENT',
      participations: PARTICIPATIONS,
    });

    expect(html).toContain('참여 프로그램');
    expect(html).toContain('href="/programs/program-1"');
    expect(html).toContain('href="/programs/program%2F2"');
    expect(html).toContain('합성 팀 · 팀장');
    expect(html).toContain('혼자 하는 팀');
    expect(html).not.toContain('혼자 하는 팀 · 팀장');
    expect(html).not.toContain('참여 프로그램·팀');
  });

  it('참여 이력이 없는 학생에게는 없다고만 알린다', () => {
    const html = renderForm(values(), { role: 'STUDENT', participations: [] });

    expect(html).toContain('참여 프로그램이 없습니다.');
    expect(html).not.toContain('data-slot="user-participation-list"');
  });

  it('참여 이력이 없는 교직원에게는 구역을 그리지 않는다', () => {
    const html = renderForm(values({ studentId: '', savedStudentId: '' }), {
      role: 'STAFF',
      participations: [],
    });

    expect(html).not.toContain('참여 프로그램');
  });

  it('참여 중인 교직원에게는 같은 구역을 보여 준다', () => {
    const html = renderForm(values({ studentId: '', savedStudentId: '' }), {
      role: 'STAFF',
      participations: PARTICIPATIONS,
    });

    expect(html).toContain('참여 프로그램');
    expect(html).toContain('href="/programs/program-1"');
  });
});

describe('settings form view', () => {
  it('조회 중 설정 Skeleton을 표시한다', () => {
    const html = renderToStaticMarkup(<SettingsSkeleton />);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('설정을 불러오는 중');
    expect(html).toContain('animate-pulse');
  });

  it('학생에게 학번은 읽기 전용이고 이름·전화번호·학과·알림 필드를 표시한다', () => {
    const html = renderForm(values(), { role: 'STUDENT' });

    expect(html).toContain('settings-student-id');
    expect(html).toMatch(/readOnly=""|readonly=""/i);
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-readonly="true"');
    expect(html).toContain('settings-name');
    expect(html).toContain('settings-phone');
    expect(html).toContain('settings-department');
    expect(html).toContain('settings-notification-email');
    expect(html).toContain('마감 임박 알림 받기');
    expect(html).toContain('합성 사용자');
    expect(html).toContain(TEN_DIGIT_PHONE);
    expect(html).toContain('user@example.com');
    expect(html).toContain('noValidate');
  });

  it('학번이 없는 교직원에게는 학번 칸을 아예 보여 주지 않는다', () => {
    const html = renderForm(values({ studentId: '', savedStudentId: '' }), {
      role: 'STAFF',
    });

    expect(html).not.toContain('settings-student-id');
    expect(html).toContain('settings-staff-number');
    expect(html).toContain('사번을 입력해 주세요.');
    expect(html).toContain('settings-phone');
    expect(html).toContain('settings-name');
    expect(html).toContain('settings-department');
  });

  it('교직원도 이미 저장된 학번은 읽기 전용으로 보여 준다', () => {
    const html = renderForm(values(), { role: 'STAFF' });

    expect(html).toContain('settings-student-id');
    expect(html).toContain('aria-readonly="true"');
    expect(html).toContain('학번은 변경할 수 없습니다.');
    expect(html).toContain('1'.repeat(6));

    expect(html).not.toContain('>선택</span>');
  });

  it('교직원 사번 필드는 저장된 값을 보여 주고 숫자 입력 제약을 두지 않는다', () => {
    const html = renderForm(values({ staffNumber: 'EMP-A-42' }), {
      role: 'STAFF',
    });

    expect(html).toContain('id="settings-staff-number"');
    expect(html).toContain('value="EMP-A-42"');
    expect(html).toContain('사번을 입력해 주세요.');
    expect(html).not.toMatch(
      /id="settings-staff-number"[^>]*(?:maxLength|maxlength)=/,
    );
    expect(html).not.toMatch(
      /id="settings-staff-number"[^>]*(?:inputmode="numeric"|type="number")/,
    );
  });

  it('학생·관리자에게는 교직원 사번 필드를 보여 주지 않는다', () => {
    expect(renderForm(values(), { role: 'STUDENT' })).not.toContain(
      'settings-staff-number',
    );
    expect(renderForm(values(), { role: 'ADMIN' })).not.toContain(
      'settings-staff-number',
    );
  });

  it('관리자에게는 학번 칸만 감추고 학과는 받는다', () => {
    const html = renderForm(values({ studentId: '', savedStudentId: '' }), {
      role: 'ADMIN',
    });

    expect(html).not.toContain('settings-student-id');
    expect(html).toContain('settings-phone');
    expect(html).toContain('settings-department');
    expect(html).toContain('settings-name');
    expect(html).toContain('settings-notification-email');
  });

  it('학과가 비면 역할과 무관하게 필수 오류를 만든다', () => {
    const emptyProfileFields = values({
      studentId: '',
      savedStudentId: '',
      departmentOption: '',
      otherDepartment: '',
    });

    expect(
      renderForm(emptyProfileFields, {
        role: 'ADMIN',
        showValidationErrors: true,
      }),
    ).toContain('학과를 선택하거나 입력해 주세요.');
    expect(
      renderForm(emptyProfileFields, {
        role: 'STAFF',
        showValidationErrors: true,
      }),
    ).toContain('학과를 선택하거나 입력해 주세요.');
  });

  it('오류가 떠도 형식 안내를 남기고 둘 다 낭독되게 묶는다', () => {
    const html = renderForm(
      values({ studentId: '12', savedStudentId: '', phone: '1'.repeat(3) }),
      { showValidationErrors: true },
    );

    expect(html).toContain('숫자 6자리 · 사용자가 입력한 식별 정보');
    expect(html).toContain('학번은 숫자 6자리로 입력해 주세요.');
    expect(html).toContain(
      '프로그램 운영진이 선정·팀 운영 안내를 연락할 때 사용합니다.',
    );
    expect(html).toContain('전화번호는 숫자 10~11자리로 입력해 주세요.');

    expect(html).toContain(
      'aria-describedby="settings-student-id-description settings-student-id-error"',
    );
    expect(html).toContain(
      'aria-describedby="settings-phone-description settings-phone-error"',
    );
  });

  it('사번 오류를 입력 필드와 연결한다', () => {
    const html = renderForm(values({ staffNumber: '가'.repeat(101) }), {
      role: 'STAFF',
      showValidationErrors: true,
    });

    expect(html).toContain('교직원 번호는 100자 이하로 입력해 주세요.');
    expect(html).toContain(
      'aria-describedby="settings-staff-number-description settings-staff-number-error"',
    );
    expect(html).toContain('id="settings-staff-number-error"');
  });

  it('오류가 없으면 안내만 가리킨다', () => {
    const html = renderForm(values(), { showValidationErrors: true });

    expect(html).toContain(
      'aria-describedby="settings-student-id-description"',
    );
    expect(html).toContain('aria-describedby="settings-phone-description"');
    expect(html).not.toContain('settings-phone-error');
  });

  it('잘못된 이름·전화번호·학과·이메일을 인라인 오류로 표시하고 저장 버튼은 제출 가능하게 둔다', () => {
    const html = renderForm(
      values({
        name: ' ',
        phone: '1'.repeat(3),
        departmentOption: OTHER_DEPARTMENT,
        otherDepartment: '',
        notificationEmail: 'not-an-email',
      }),
      { showValidationErrors: true },
    );

    expect(html).toContain('이름을 입력해 주세요.');
    expect(html).toContain('전화번호는 숫자 10~11자리로 입력해 주세요.');
    expect(html).toContain('학과를 선택하거나 입력해 주세요.');
    expect(html).toContain('이메일 형식이 올바르지 않습니다.');

    expect(html).toContain('>저장</button>');
    expect(html).not.toMatch(/type="submit"[^>]*disabled/);
  });

  it('이메일 오류를 입력 필드와 연결한다', () => {
    const invalidHtml = renderForm(
      values({ notificationEmail: 'not-an-email' }),
      { showValidationErrors: true },
    );
    const validHtml = renderForm(values(), { showValidationErrors: true });

    expect(invalidHtml).toContain(
      'aria-describedby="settings-notification-email-error"',
    );
    expect(invalidHtml).toContain('id="settings-notification-email-error"');
    expect(validHtml).not.toContain('settings-notification-email-error');
  });

  it('이름·기타 학과 길이 제한과 오류 메시지를 표시한다', () => {
    const html = renderForm(
      values({
        name: '가'.repeat(PROFILE_NAME_MAX_LENGTH + 1),
        departmentOption: OTHER_DEPARTMENT,
        otherDepartment: '나'.repeat(PROFILE_DEPARTMENT_MAX_LENGTH + 1),
      }),
      { showValidationErrors: true },
    );

    expect(html).toContain(`maxLength="${PROFILE_NAME_MAX_LENGTH}"`);
    expect(html).toContain(`maxLength="${PROFILE_DEPARTMENT_MAX_LENGTH}"`);
    expect(html).toContain('이름은 100자 이하로 입력해 주세요.');
    expect(html).toContain('학과는 100자 이하로 입력해 주세요.');
  });

  it('알림 API 불가 시 프로필만 편집하고 알림 섹션 안내를 보여 준다', () => {
    const html = renderForm(values({ notificationEmail: '' }), {
      notificationAvailable: false,
      showValidationErrors: true,
    });

    expect(html).toContain('알림 설정을 사용할 수 없습니다');
    expect(html).toContain(notificationUnavailableMessage('forbidden'));
    expect(html).not.toContain('settings-notification-email');
    expect(html).not.toContain('이메일 형식이 올바르지 않습니다.');

    expect(html).toContain('>저장</button>');
  });

  it('알림 조회 실패 자리에 알림만 다시 불러오는 버튼을 둔다', () => {
    const html = renderForm(values(), { notificationAvailable: false });

    expect(html).toContain('알림 설정 다시 불러오기');

    expect(html).toContain('type="button"');
  });

  it('알림을 다시 불러오는 동안에는 버튼을 진행 상태로 잠근다', () => {
    const html = renderForm(values(), {
      notificationAvailable: false,
      isRetryingNotification: true,
    });

    expect(html).toContain('알림 설정 불러오는 중…');
    expect(html).not.toContain('알림 설정 다시 불러오기');
    expect(html).toContain('disabled=""');
  });

  it('저장 중 중복 클릭을 막고 성공 toast·실패 Alert를 표시한다', () => {
    const savingHtml = renderForm(values(), { isSubmitting: true });
    const toastHtml = renderForm(values(), {
      toastMessage: '저장되었습니다.',
    });
    const failedHtml = renderForm(values(), {
      submitError: '잠시 후 다시 시도해 주세요.',
    });

    expect(savingHtml).toContain('저장 중…');
    expect(savingHtml).toContain('disabled=""');
    expect(toastHtml).toContain('저장되었습니다.');
    expect(failedHtml).toContain('저장 결과를 확인해 주세요');
    expect(failedHtml).toContain('잠시 후 다시 시도해 주세요.');
  });
});
