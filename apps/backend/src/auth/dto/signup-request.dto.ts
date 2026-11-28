import { ApiProperty } from '@nestjs/swagger';
import {
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsString,
  ValidateIf,
} from 'class-validator';
import { DepartmentType, MemberKind } from '../../users/user-contract.config';

export class SignupRequestDto {
  @IsString()
  declare readonly flowId: string;

  @IsEnum(MemberKind)
  @ApiProperty({ enum: MemberKind })
  declare readonly memberKind: MemberKind;

  @IsString()
  declare readonly name: string;

  @IsString()
  declare readonly department: string;

  @ValidateIf((_value, field) => field !== undefined)
  @IsEnum(DepartmentType)
  declare readonly departmentType?: DepartmentType;

  @ValidateIf((_value, field) => field !== undefined)
  @IsString()
  declare readonly studentId?: string;

  @ValidateIf((_value, field) => field !== undefined)
  @IsString()
  declare readonly phone?: string;

  @ValidateIf((_value, field) => field !== undefined)
  @IsString()
  declare readonly staffNumber?: string;

  @IsString()
  @IsNotEmpty()
  declare readonly policyVersion: string;

  @IsArray()
  @IsString({ each: true })
  declare readonly acceptedItems: string[];
}
