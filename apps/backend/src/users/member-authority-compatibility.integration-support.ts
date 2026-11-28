import { SignupProfileValidationService } from './signup-profile-validation.service';
import { requestHistory } from './user-history.integration-fixture';

import { AdminRepository } from './admin.repository';
import { UserTransitionRepository } from './user-transition.repository';
import {
  DepartmentType,
  MemberKind,
  StaffAccessRequestStatus,
} from './user-contract.config';
import { AdminAccessReadOrderingRepository } from './admin-access-read-ordering.repository';
import { AdminAccessReadRepository } from './admin-access-read.repository';
import { AdminAccessHistoryRepository } from './admin-access-history.repository';
import { AccountStatus } from '@prisma/client';
import { UserHistoryRepository } from './user-history.repository';
import { PrismaService } from '../platform/prisma.service';
import { AdminAccessRepository } from './admin-access.repository';
import { AdminAccessService } from './admin-access.service';
import { MemberSignupRepository } from './member-signup.repository';
import { UserPolicyRepository } from './user-policy.repository';
import { CONSENT_POLICY_VERSION } from './consents.service';
import type { PatchUserProfileInput } from './profile-validation.config';
import type { SignupContext } from '../platform/signup-token.types';
import { HistoryMetadataService } from '../platform/history-metadata.service';
import { AdminAccessMutationService } from './admin-access-mutation.service';
import { UserProfileService } from './user-profile.service';
import { canonicalUserCreate } from './canonical-user-fixture';
export const compatibilityPrisma = new PrismaService();
const signup = new MemberSignupRepository(
  compatibilityPrisma,
  new UserPolicyRepository(compatibilityPrisma),
  new UserTransitionRepository(),
);
const signupValidation = new SignupProfileValidationService(
  new UserProfileService(),
);
export const compatibilityAccess = new AdminAccessService(
  new AdminAccessRepository(
    compatibilityPrisma,
    new AdminAccessHistoryRepository(),
    new AdminAccessReadRepository(new AdminAccessReadOrderingRepository()),
    new AdminRepository(compatibilityPrisma),
    new UserTransitionRepository(),
  ),
  new UserHistoryRepository(new UserTransitionRepository()),
  new AdminAccessMutationService(
    new HistoryMetadataService(),
    new UserProfileService(),
  ),
);
const TEST_PREFIX = 'test:task8:member-authority:';
let sequence = 0;
export function signupContext(label: string): SignupContext {
  sequence += 1;
  return {
    mode: 'NEW',
    fid: `${TEST_PREFIX}${label}:${sequence}`,
    exp: Math.floor(Date.now() / 1000) + 60,
    githubId: String(9008000000n + BigInt(sequence)),
    login: `synthetic-${label}-${sequence}`,
    name: null,
    avatarUrl: null,
    email: null,
    accessToken: 'synthetic',
  };
}
export function register(
  context: SignupContext,
  kind: MemberKind,
  input: PatchUserProfileInput,
) {
  return signup.register(
    context,
    signupValidation.validate(kind, input),
    CONSENT_POLICY_VERSION,
  );
}
export async function createSignedUpUser(
  label: string,
  kind: MemberKind,
  input: PatchUserProfileInput,
) {
  const result = await register(signupContext(label), kind, input);
  if (result.kind !== 'registered') {
    throw new Error(`Expected signed-up fixture, received ${result.kind}`);
  }
  return { id: result.userId, githubId: result.githubId };
}
export function signUpStaff(label: string) {
  return createSignedUpUser(label, MemberKind.STAFF, {
    name: '합성 교직원',
    departmentType: DepartmentType.DEPARTMENT,
    department: '소프트웨어공학과',
  });
}
export async function createAdmin(label: string) {
  sequence += 1;
  return compatibilityPrisma.user.create({
    data: canonicalUserCreate({
      id: `${TEST_PREFIX}${label}:${sequence}`,
      githubId: 9008000000n + BigInt(sequence),
      nickname: `synthetic-${label}-${sequence}`,
      hasAdminAccess: true,
    }),
    select: { id: true, githubId: true },
  });
}
export function pendingRequest(userId: string) {
  return requestHistory(compatibilityPrisma, userId)
    .then((rows) =>
      rows.filter((row) => row.status === StaffAccessRequestStatus.PENDING),
    )
    .then((rows) => {
      const row = rows[0];
      if (!row) throw new TypeError('Expected request history fixture');
      return row;
    });
}
export function storedMember(userId: string) {
  return compatibilityPrisma.user.findUniqueOrThrow({
    include: { admin: true },
    where: { id: userId },
  });
}
export const ACTIVE_ACCESS_STATE = {
  expectedAccountStatus: AccountStatus.ACTIVE,
  desiredAccountStatus: AccountStatus.ACTIVE,
} as const;
