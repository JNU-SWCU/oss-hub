import { DomainException } from '../platform/error-code.error';
import {
  CONSENT_ERROR_CODES,
  ConsentErrorCode,
} from './consent-error-code.error';
import type { StaffAccessRequestRepository } from './staff-access-request.repository';
import { StaffAccessRequestService } from './staff-access-request.service';

it('재신청은 트랜잭션 전에 동의를 확인한다', async () => {
  const githubId = 424242n;
  const consentError = new DomainException(
    CONSENT_ERROR_CODES[ConsentErrorCode.REQUIRED_CONSENT_MISSING],
  );
  const requireCurrent = jest.fn().mockRejectedValue(consentError);
  const withTransaction = jest.fn();
  const service = new StaffAccessRequestService(
    { withTransaction } as unknown as StaffAccessRequestRepository,
    { requireCurrent },
  );

  await expect(service.retryStaffRequest(githubId)).rejects.toBe(consentError);
  expect(requireCurrent).toHaveBeenCalledWith(githubId);
  expect(withTransaction).not.toHaveBeenCalled();
});
