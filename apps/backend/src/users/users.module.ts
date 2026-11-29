import { AdminRepository } from './admin.repository';
import { UserHistoryRepository } from './user-history.repository';
import { UserTransitionRepository } from './user-transition.repository';
import { UserPolicyRepository } from './user-policy.repository';
import { AdminAccessReadOrderingRepository } from './admin-access-read-ordering.repository';
import { AdminAccessReadRepository } from './admin-access-read.repository';
import { AdminAccessHistoryRepository } from './admin-access-history.repository';
import { Module } from '@nestjs/common';
import { PlatformModule } from '../platform/platform.module';
import { AdminAccessRepository } from './admin-access.repository';
import { AdminAccessService } from './admin-access.service';
import { AdminProfileRepository } from './admin-profile.repository';
import { AdminProfileService } from './admin-profile.service';
import { AccountDeactivationController } from './account-deactivation.controller';
import { AccountDeactivationRepository } from './account-deactivation.repository';
import { AccountDeactivationService } from './account-deactivation.service';
import { IndependentAuthorityRepository } from './independent-authority.repository';
import { IndependentAuthorityService } from './independent-authority.service';
import { MemberRegistrationResetRepository } from './member-registration-reset.repository';
import { MemberRegistrationResetService } from './member-registration-reset.service';
import { UsersController } from './users.controller';
import { UsersRepository } from './users.repository';
import { UsersService } from './users.service';
import { UserProfileService } from './user-profile.service';
import { ConsentsController } from './consents.controller';
import { StaffAccessRequestRepository } from './staff-access-request.repository';
import { ConsentsService } from './consents.service';
import { StaffAccessRequestService } from './staff-access-request.service';
import { MemberSignupRepository } from './member-signup.repository';
import { MemberSignupService } from './member-signup.service';
import { RoleRequestsController } from './role-requests.controller';
import { AdminAccessMutationService } from './admin-access-mutation.service';
import { AdminProfileMutationService } from './admin-profile-mutation.service';

import { RequiredConsentService } from './required-consent.service';
import { SignupProfileValidationService } from './signup-profile-validation.service';

@Module({
  imports: [PlatformModule],

  controllers: [
    AccountDeactivationController,
    UsersController,
    RoleRequestsController,
    ConsentsController,
  ],
  providers: [
    AdminRepository,
    UserPolicyRepository,
    UserHistoryRepository,
    UserTransitionRepository,
    AdminAccessReadOrderingRepository,
    AdminAccessReadRepository,
    AdminAccessHistoryRepository,
    AccountDeactivationRepository,
    AccountDeactivationService,
    AdminAccessRepository,
    AdminAccessMutationService,
    AdminAccessService,
    IndependentAuthorityRepository,
    IndependentAuthorityService,
    MemberRegistrationResetRepository,
    MemberRegistrationResetService,
    AdminProfileRepository,
    AdminProfileMutationService,
    AdminProfileService,
    UsersRepository,
    UsersService,
    ConsentsService,
    RequiredConsentService,
    SignupProfileValidationService,
    StaffAccessRequestRepository,
    StaffAccessRequestService,
    MemberSignupRepository,
    MemberSignupService,
    UserProfileService,
  ],
  exports: [
    MemberSignupService,
    UsersService,
    ConsentsService,
    AdminAccessMutationService,
    AdminAccessService,
    AdminProfileService,
    IndependentAuthorityService,
    MemberRegistrationResetService,
    UserProfileService,
  ],
})
export class UsersModule {}
