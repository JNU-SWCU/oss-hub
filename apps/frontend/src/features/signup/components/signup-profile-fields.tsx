import { FormSection } from '@/components';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { ProfileMemberKind } from '@/lib/profile/profile-requirements';
import { PROFILE_NAME_MAX_LENGTH } from '@/lib/profile/profile-state';
import type { ProfileFormErrors, ProfileFormValues } from '@/lib/profile/types';
import { ProfileDepartmentFields } from '@/components/profile/profile-department-fields';

const NAME_ERROR_ID = 'profile-name-error';
const STUDENT_ID_ERROR_ID = 'profile-student-id-error';
const STUDENT_ID_DESCRIPTION_ID = 'profile-student-id-description';
const PHONE_ERROR_ID = 'profile-phone-error';
const PHONE_DESCRIPTION_ID = 'profile-phone-description';

interface SignupProfileFieldsProps {
  readonly memberKind: ProfileMemberKind;
  readonly values: ProfileFormValues;
  readonly errors: ProfileFormErrors;
  readonly showRequiredErrors: boolean;
  readonly onChange: (patch: Partial<ProfileFormValues>) => void;
}

export function SignupProfileFields({
  memberKind,
  values,
  errors,
  showRequiredErrors,
  onChange,
}: SignupProfileFieldsProps) {
  const isStudent = memberKind === 'STUDENT';
  const showNameError = showRequiredErrors && errors.name !== null;
  const showStudentIdError =
    errors.studentId !== null &&
    (showRequiredErrors || values.studentId.length > 0);
  const showPhoneError =
    isStudent &&
    errors.phone !== null &&
    (showRequiredErrors || values.phone.length > 0);
  const showDepartmentError = showRequiredErrors && errors.department !== null;
  return (
    <FormSection title="기본 정보">
      <Field data-invalid={showNameError || undefined}>
        <FieldLabel htmlFor="profile-name">
          이름
          <RequiredMark />
        </FieldLabel>
        <Input
          id="profile-name"
          name="name"
          autoComplete="name"
          aria-required="true"
          maxLength={PROFILE_NAME_MAX_LENGTH}
          value={values.name}
          aria-invalid={showNameError}
          aria-describedby={showNameError ? NAME_ERROR_ID : undefined}
          onChange={(event) => onChange({ name: event.target.value })}
        />
        {showNameError ? (
          <FieldError id={NAME_ERROR_ID}>{errors.name}</FieldError>
        ) : null}
      </Field>

      {isStudent ? (
        <Field data-invalid={showStudentIdError || undefined}>
          <FieldLabel htmlFor="profile-student-id">
            학번
            <RequiredMark />
          </FieldLabel>
          <Input
            id="profile-student-id"
            name="studentId"
            inputMode="numeric"
            autoComplete="off"
            maxLength={6}
            value={values.studentId}
            aria-invalid={showStudentIdError}
            aria-describedby={
              showStudentIdError
                ? `${STUDENT_ID_DESCRIPTION_ID} ${STUDENT_ID_ERROR_ID}`
                : STUDENT_ID_DESCRIPTION_ID
            }
            onChange={(event) =>
              onChange({
                studentId: event.target.value.replace(/\D/g, ''),
              })
            }
          />
          <FieldDescription id={STUDENT_ID_DESCRIPTION_ID}>
            숫자 6자리 · 사용자가 입력한 식별 정보
          </FieldDescription>
          {showStudentIdError ? (
            <FieldError id={STUDENT_ID_ERROR_ID}>{errors.studentId}</FieldError>
          ) : null}
        </Field>
      ) : null}

      {isStudent ? (
        <Field data-invalid={showPhoneError || undefined}>
          <FieldLabel htmlFor="profile-phone">
            전화번호
            <RequiredMark />
          </FieldLabel>
          <Input
            id="profile-phone"
            name="phone"
            type="tel"
            inputMode="numeric"
            autoComplete="tel"
            maxLength={11}
            value={values.phone}
            aria-required="true"
            aria-invalid={showPhoneError}
            aria-describedby={
              showPhoneError
                ? `${PHONE_DESCRIPTION_ID} ${PHONE_ERROR_ID}`
                : PHONE_DESCRIPTION_ID
            }
            onChange={(event) => onChange({ phone: event.target.value })}
          />
          <FieldDescription id={PHONE_DESCRIPTION_ID}>
            프로그램 운영진이 선정·팀 운영 안내를 연락할 때 사용합니다.
          </FieldDescription>
          {showPhoneError ? (
            <FieldError id={PHONE_ERROR_ID}>{errors.phone}</FieldError>
          ) : null}
        </Field>
      ) : null}

      <ProfileDepartmentFields
        memberKind={memberKind}
        values={values}
        showError={showDepartmentError}
        error={errors.department}
        onChange={onChange}
      />
    </FormSection>
  );
}

function RequiredMark() {
  return (
    <span className="ml-1 text-small font-semibold text-cosmos-repository">
      필수
    </span>
  );
}
