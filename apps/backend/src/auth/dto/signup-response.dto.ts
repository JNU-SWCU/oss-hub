import { ApiProperty } from '@nestjs/swagger';
import type { MemberSignupOutcome } from '../../users/member-signup.types';
import { MemberKind } from '../../users/user-contract.config';

export class SignupResponseDto {
  @ApiProperty({ enum: MemberKind })
  declare readonly memberKind: MemberKind;

  @ApiProperty({ enum: ['NOT_REQUIRED', 'PENDING'] })
  declare readonly approvalStatus: MemberSignupOutcome['approvalStatus'];

  @ApiProperty({ type: Boolean })
  declare readonly sessionIssued: boolean;

  static from(
    result: MemberSignupOutcome & { sessionIssued: boolean },
  ): SignupResponseDto {
    return {
      memberKind: result.memberKind,
      approvalStatus: result.approvalStatus,
      sessionIssued: result.sessionIssued,
    };
  }
}
