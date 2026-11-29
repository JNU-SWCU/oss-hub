import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api-client';
import { classifyProfileApiError } from '@/features/profile/api';
import {
  isConsistentCompleteProfile,
  isDepartmentRequiredForProfile,
  isProfileComplete,
  isStoredStudentId,
  isValidDepartment,
  isValidPhone,
  isValidProfileName,
  isValidStudentId,
  profileFieldRequirement,
  type ProfileRole,
} from '@/lib/profile/profile-requirements';

const STUDENT_ID = '1'.repeat(6);
const TEN_DIGIT_PHONE = '1'.repeat(10);
const ELEVEN_DIGIT_PHONE = '2'.repeat(11);

function fields(overrides: {
  readonly name?: string;
  readonly studentId?: string | null;
  readonly department?: string | null;
  readonly phone?: string | null;
}) {
  return {
    name: '합성 사용자',
    studentId: STUDENT_ID,
    department: '인공지능학부',
    phone: TEN_DIGIT_PHONE,
    ...overrides,
  };
}

describe('profile field requirements', () => {
  it.each([
    ['STUDENT', true, true, true],
    ['STAFF', false, false, true],
    ['ADMIN', false, false, false],
  ] as const)(
    '%s의 필수 항목을 정의한다',
    (role, studentId, phone, department) => {
      expect(profileFieldRequirement(role)).toEqual({
        studentId,
        phone,
        department,
      });
    },
  );

  it('역할 미배정(null)은 학생 기준을 따른다 — 역할 선택이 프로필 다음 단계다', () => {
    expect(profileFieldRequirement(null)).toEqual(
      profileFieldRequirement('STUDENT'),
    );
  });
});

describe('role-aware profile completion', () => {
  it('학생은 이름·학번·전화번호·학과가 모두 있어야 완성이다', () => {
    expect(isProfileComplete(fields({}), 'STUDENT')).toBe(true);
    expect(isProfileComplete(fields({ studentId: null }), 'STUDENT')).toBe(
      false,
    );
    expect(isProfileComplete(fields({ department: null }), 'STUDENT')).toBe(
      false,
    );
    expect(isProfileComplete(fields({ phone: null }), 'STUDENT')).toBe(false);
  });

  it('교직원은 학번이 없어도 완성이다', () => {
    expect(isProfileComplete(fields({ studentId: null }), 'STAFF')).toBe(true);
    expect(
      isProfileComplete(fields({ studentId: null, department: null }), 'STAFF'),
    ).toBe(false);
  });

  it('관리자는 학번·학과가 없어도 이름만 있으면 완성이다', () => {
    expect(
      isProfileComplete(fields({ studentId: null, department: null }), 'ADMIN'),
    ).toBe(true);
  });

  it.each(['STUDENT', 'STAFF', 'ADMIN'] as const)(
    '%s도 이름이 비면 완성이 아니다',
    (role: ProfileRole) => {
      expect(isProfileComplete(fields({ name: '   ' }), role)).toBe(false);
    },
  );

  it('요구되는 항목의 형식은 계속 검사한다', () => {
    expect(isProfileComplete(fields({ studentId: '12A456' }), 'STUDENT')).toBe(
      false,
    );
    expect(isProfileComplete(fields({ department: '   ' }), 'STAFF')).toBe(
      false,
    );
    expect(
      isProfileComplete(
        fields({ phone: `${'1'.repeat(3)}-${'2'.repeat(4)}` }),
        'STUDENT',
      ),
    ).toBe(false);

    expect(isProfileComplete(fields({ studentId: '12A456' }), 'STAFF')).toBe(
      true,
    );
  });
});

describe('server isComplete consistency', () => {
  it('값이 없는 항목은 역할 차이일 수 있으므로 모순으로 보지 않는다', () => {
    expect(
      isConsistentCompleteProfile(
        fields({ studentId: null, department: null, phone: null }),
      ),
    ).toBe(true);
  });

  it('이름이 비었거나 실려 온 값의 형식이 틀리면 모순이다', () => {
    expect(isConsistentCompleteProfile(fields({ name: '   ' }))).toBe(false);
    expect(isConsistentCompleteProfile(fields({ studentId: '' }))).toBe(false);
    expect(isConsistentCompleteProfile(fields({ studentId: '12A456' }))).toBe(
      false,
    );
    expect(isConsistentCompleteProfile(fields({ department: '   ' }))).toBe(
      false,
    );
    expect(
      isConsistentCompleteProfile(
        fields({ phone: `${'1'.repeat(3)}-${'2'.repeat(4)}` }),
      ),
    ).toBe(false);
  });
});

describe('학번을 함께 저장할 때의 학과', () => {
  it('학과가 필수가 아닌 역할도 학번을 적으면 학과가 필요해진다', () => {
    expect(isDepartmentRequiredForProfile('ADMIN', '')).toBe(false);
    expect(isDepartmentRequiredForProfile('ADMIN', '   ')).toBe(false);
    expect(isDepartmentRequiredForProfile('ADMIN', STUDENT_ID)).toBe(true);
  });

  it('학과가 원래 필수인 역할은 학번과 무관하게 그대로다', () => {
    for (const role of ['STUDENT', 'STAFF'] as const) {
      expect(isDepartmentRequiredForProfile(role, '')).toBe(true);
      expect(isDepartmentRequiredForProfile(role, STUDENT_ID)).toBe(true);
    }
  });
});

const PROFILE_UNICODE_CONTRACT = {
  asciiName: 'Synthetic User',
  hangulName: '합성가',
  combiningMark: '\u0301',
  emoji: '😀',
  sixDigitId: '100001',
  legacyStoredIds: ['100001', '1000012', '1000012345'] as const,
  legacyTenDigitId: '1000012345',
  blank: '   \n\t  ',
  nonSixDigitIds: ['12A456', '10000', '1000012', '１２３４５６'] as const,
  phone: TEN_DIGIT_PHONE,
  elevenDigitPhone: ELEVEN_DIGIT_PHONE,
  nonPhoneNumbers: [
    '1'.repeat(9),
    '1'.repeat(12),
    `${'1'.repeat(3)}-${'2'.repeat(4)}-${'3'.repeat(4)}`,
    `${'1'.repeat(3)} ${'2'.repeat(4)} ${'3'.repeat(4)}`,
    `${'1'.repeat(3)}.${'2'.repeat(4)}.${'3'.repeat(4)}`,
  ] as const,
} as const;

const nfdCombiningE = `e${PROFILE_UNICODE_CONTRACT.combiningMark}`;

describe('unicode name and student-id contract', () => {
  it.each([
    ['ASCII', PROFILE_UNICODE_CONTRACT.asciiName],
    ['Hangul NFC', PROFILE_UNICODE_CONTRACT.hangulName],
    ['Hangul NFD', PROFILE_UNICODE_CONTRACT.hangulName.normalize('NFD')],
    ['combining marks', nfdCombiningE.repeat(100)],
    ['emoji/surrogate pairs', PROFILE_UNICODE_CONTRACT.emoji.repeat(100)],
    ['NFD Hangul 100 syllables', '가'.repeat(100).normalize('NFD')],
  ] as const)(
    'accepts %s after NFC within 100 code points',
    (_label: string, name: string) => {
      expect(isValidProfileName(name)).toBe(true);
      expect(isValidDepartment(name)).toBe(true);
    },
  );

  it('accepts six digits for new student IDs and keeps legacy 6-10 stored IDs complete', () => {
    expect(isValidStudentId(PROFILE_UNICODE_CONTRACT.sixDigitId)).toBe(true);
    for (const studentId of PROFILE_UNICODE_CONTRACT.legacyStoredIds) {
      expect(isStoredStudentId(studentId)).toBe(true);
      expect(
        isProfileComplete(
          fields({ name: PROFILE_UNICODE_CONTRACT.hangulName, studentId }),
          'STUDENT',
        ),
      ).toBe(true);
    }
  });

  it('rejects blank names and department after trim', () => {
    expect(isValidProfileName(PROFILE_UNICODE_CONTRACT.blank)).toBe(false);
    expect(isValidDepartment(PROFILE_UNICODE_CONTRACT.blank)).toBe(false);
    expect(isValidProfileName('')).toBe(false);
  });

  it('rejects 101 code points after NFC', () => {
    expect(isValidProfileName(nfdCombiningE.repeat(101))).toBe(false);
    expect(isValidProfileName('가'.repeat(101))).toBe(false);
    expect(isValidProfileName(PROFILE_UNICODE_CONTRACT.emoji.repeat(101))).toBe(
      false,
    );
    expect(isValidDepartment('가'.repeat(101))).toBe(false);
  });

  it('maps duplicate student IDs to USR_004', () => {
    const error = new ApiError({
      type: 'about:blank',
      title: 'synthetic',
      status: 409,
      detail: 'synthetic',
      instance: '/users/me/profile',
      code: 'USR_004',
    });
    expect(classifyProfileApiError(error)).toBe('student-id-taken');
  });

  it('rejects non-six-digit new student IDs', () => {
    for (const studentId of PROFILE_UNICODE_CONTRACT.nonSixDigitIds) {
      expect(isValidStudentId(studentId)).toBe(false);
    }
    expect(isValidStudentId(PROFILE_UNICODE_CONTRACT.legacyTenDigitId)).toBe(
      false,
    );
  });

  it('accepts only 10-11 digit phone numbers', () => {
    expect(isValidPhone(PROFILE_UNICODE_CONTRACT.phone)).toBe(true);
    expect(isValidPhone(PROFILE_UNICODE_CONTRACT.elevenDigitPhone)).toBe(true);
    for (const phone of PROFILE_UNICODE_CONTRACT.nonPhoneNumbers) {
      expect(isValidPhone(phone)).toBe(false);
    }
  });
});

describe('본인 프로필 NFC 코드 포인트 길이', () => {
  it.each(['😀'.repeat(100), 'e\u0301'.repeat(100), ` ${'a'.repeat(100)} `])(
    '경계 입력의 현재 판정을 유지한다',
    (value) => {
      expect(isValidProfileName(value)).toBe(true);
      expect(isValidDepartment(value)).toBe(true);
    },
  );
});
