import { type StaffAccessRequestStatus } from '../user-contract.config';

import type { StaffAccessRequestRecord } from '../staff-access-request.repository';
import { RoleRequestResponseDto } from './role-request-response.dto';

export class MyStaffAccessRequestResponseDto {
  declare readonly status: 'NONE' | StaffAccessRequestStatus;
  declare readonly request: RoleRequestResponseDto | null;

  static from(
    record: StaffAccessRequestRecord | null,
  ): MyStaffAccessRequestResponseDto {
    if (record === null) {
      return { status: 'NONE', request: null };
    }
    const request = RoleRequestResponseDto.from(record);
    return { status: request.status, request };
  }
}
