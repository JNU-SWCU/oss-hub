import { ApiProperty } from '@nestjs/swagger';
import type { MemberSignupOutcome } from '../../users/member-signup.types';
import { MemberKind } from '../../users/user-contract.config';

export class SignupResponseDto {
  @ApiProperty({ enum: MemberKind })
  declare readonly memberKind: MemberKind;

  @ApiProperty({ enum: ['NOT_REQUIRED', 'PENDING'] })
  declare readonly approvalStatus: MemberSignupOutcome['approvalStatus'];

  static from(result: MemberSignupOutcome): SignupResponseDto {
    return {
      memberKind: result.memberKind,
      approvalStatus: result.approvalStatus,
    };
  }
}
