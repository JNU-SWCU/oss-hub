import { ApiProperty } from '@nestjs/swagger';
import type {
  ConsentPolicy,
  ConsentRequiredItem,
} from '../../users/consents.service';
import type { SignupContextView } from '../auth-flow.service';

export class SignupPolicyItemResponseDto implements ConsentRequiredItem {
  @ApiProperty({ type: String })
  declare readonly key: ConsentRequiredItem['key'];
  declare readonly label: string;
  declare readonly documentUrl: string;

  static from(item: ConsentRequiredItem): SignupPolicyItemResponseDto {
    return { key: item.key, label: item.label, documentUrl: item.documentUrl };
  }
}

export class SignupPolicyResponseDto {
  declare readonly version: string;
  declare readonly items: SignupPolicyItemResponseDto[];

  static from(policy: ConsentPolicy): SignupPolicyResponseDto {
    return {
      version: policy.policyVersion,
      items: policy.requiredItems.map((item) =>
        SignupPolicyItemResponseDto.from(item),
      ),
    };
  }
}

export class SignupContextResponseDto {
  declare readonly githubLogin: string;

  @ApiProperty({ type: String, nullable: true })
  declare readonly avatarUrl: string | null;

  @ApiProperty({ enum: ['NEW', 'REENTRY'] })
  declare readonly mode: 'NEW' | 'REENTRY';

  declare readonly flowId: string;

  declare readonly policy: SignupPolicyResponseDto;

  @ApiProperty({ type: String, format: 'date-time' })
  declare readonly expiresAt: string;

  static from(context: SignupContextView): SignupContextResponseDto {
    return {
      githubLogin: context.githubLogin,
      avatarUrl: context.avatarUrl,
      mode: context.mode,
      flowId: context.flowId,
      policy: SignupPolicyResponseDto.from(context.policy),
      expiresAt: context.expiresAt,
    };
  }
}
