import { Injectable, Logger } from '@nestjs/common';
import { DomainException } from '../platform/error-code.error';
import { SystemErrorCode } from '../platform/system-error-code.error';
import type { SignupContext } from '../platform/signup-token.types';
import { MemberSignupRepository } from './member-signup.repository';
import { CURRENT_CONSENT_POLICY } from './consents.service';
import { RequiredConsentService } from './required-consent.service';
import { SignupProfileValidationService } from './signup-profile-validation.service';
import type { MemberSignupInput } from './member-signup.types';

const CONFLICT_MESSAGES = {
  SIGNUP_CONTEXT_CHANGED: '가입 정보가 변경되었습니다. 다시 확인해 주세요.',
  POLICY_VERSION_CHANGED: '약관이 바뀌었습니다. 다시 확인해 주세요.',
  ALREADY_MEMBER: '이미 가입한 계정입니다.',
  STUDENT_ID_TAKEN: '이미 등록된 학번입니다.',
} as const;

export type SignupConflict = keyof typeof CONFLICT_MESSAGES;

@Injectable()
export class MemberSignupService {
  private readonly logger = new Logger(MemberSignupService.name);

  constructor(
    private readonly repository: MemberSignupRepository,
    private readonly requiredConsent: RequiredConsentService,
    private readonly validation: SignupProfileValidationService,
  ) {}

  async register(context: SignupContext, input: MemberSignupInput) {
    if (input.flowId !== context.fid) this.conflict('SIGNUP_CONTEXT_CHANGED');
    const evaluation = this.requiredConsent.evaluate(
      input,
      CURRENT_CONSENT_POLICY,
    );
    if (evaluation === 'stale-policy') this.conflict('POLICY_VERSION_CHANGED');
    if (evaluation === 'missing-required-items') {
      this.logger.log({
        event: 'auth.signup.rejected',
        reason: 'REQUIRED_CONSENT_MISSING',
      });
      throw new DomainException({
        status: 400,
        code: SystemErrorCode.VALIDATION_FAILED,
        message: '필수 약관에 모두 동의해 주세요.',
      });
    }
    const profile = this.validation.validate(input.memberKind, input);
    const result = await this.repository.register(
      context,
      profile,
      CURRENT_CONSENT_POLICY.policyVersion,
    );
    if (result.kind !== 'registered') this.conflict(result.kind);
    this.logger.log({
      event: 'auth.signup.completed',
      kind: result.memberKind,
      reentry: context.mode === 'REENTRY',
    });
    return result;
  }

  private conflict(code: SignupConflict): never {
    this.logger.log({ event: 'auth.signup.rejected', reason: code });
    throw new DomainException({
      code,
      status: 409,
      message: CONFLICT_MESSAGES[code],
    });
  }
}
