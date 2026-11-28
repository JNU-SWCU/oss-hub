'use client';

import type { ReactNode } from 'react';
import { Clock3, RefreshCw, TriangleAlert, UserPen } from 'lucide-react';
import Link from 'next/link';

import { StatusMessagePage } from '@/components/status-message-page';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/lib/api-client';

import { useStaffRoleRequestMutation } from '../staff-request-queries';
import type {
  StaffAccessRequest,
  StaffAccessRequestStatus,
} from '../staff-request-types';

export const ROLE_REQUEST_RETRY_FAILURE_MESSAGE =
  '교직원 승인 요청을 제출하지 못했습니다. 요청이 접수됐는지 확인되지 않았으니, 아래 ‘상태 새로고침’으로 지금 상태를 확인한 뒤 여전히 반려면 ‘다시 승인 요청하기’를 눌러 주세요.';

const ROLE_REQUEST_RETRY_CONFLICT_STATUS = 409;

function staffAccessRequestRetryFailureMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    return ROLE_REQUEST_RETRY_FAILURE_MESSAGE;
  }

  const reason = error.message.trim();
  if (reason.length === 0) {
    return ROLE_REQUEST_RETRY_FAILURE_MESSAGE;
  }

  const nextAction =
    error.problem.status === ROLE_REQUEST_RETRY_CONFLICT_STATUS
      ? '이 화면의 상태가 오래됐을 수 있으니 아래 ‘상태 새로고침’을 눌러 확인해 주세요.'
      : '잠시 후 아래 ‘다시 승인 요청하기’를 눌러 주세요.';

  return `${reason} ${nextAction}`;
}

const PENDING_PROFILE_EDIT_PATH = '/settings';

type StaffAccessRequestView = Pick<
  StaffAccessRequest,
  'status' | 'rejectionReason'
>;

interface StaffAccessRequestStatusViewProps {
  readonly request: StaffAccessRequestView;
  readonly isRetrying: boolean;
  readonly errorMessage: string | null;
  readonly onRefresh: () => void;
  readonly onRetry: () => void;
}

interface StatusPresentation {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
}

function statusPresentation(
  request: StaffAccessRequestView,
): StatusPresentation {
  switch (request.status) {
    case 'PENDING':
    case 'APPROVED':
      return {
        icon: <Clock3 className="size-8" />,
        title: '교직원 승인을 기다리고 있습니다',

        description:
          '사업단 관리자가 승인하면 프로그램을 개설·운영할 수 있습니다. 별도 알림은 보내지 않으니 이 화면에서 승인 상태를 확인해 주세요.',
      };
    case 'REJECTED':
      return {
        icon: <TriangleAlert className="size-8" />,
        title: '교직원 승인 요청이 반려되었습니다',
        description: '반려 사유를 확인한 뒤 다시 승인을 요청할 수 있습니다.',
      };
    case 'REVOKED':
      return {
        icon: <RefreshCw className="size-8" />,
        title: '교직원 권한이 회수되었습니다',
        description: '승인을 다시 요청할 수 있습니다.',
      };
  }
}

function StaffAccessRequestStatusView({
  request,
  isRetrying,
  errorMessage,
  onRefresh,
  onRetry,
}: StaffAccessRequestStatusViewProps) {
  const presentation = statusPresentation(request);

  const isAwaitingApproval =
    request.status === 'PENDING' || request.status === 'APPROVED';

  return (
    <div data-status={request.status}>
      <StatusMessagePage
        className="break-keep"
        icon={presentation.icon}
        title={presentation.title}
        description={presentation.description}
        action={
          <div className="flex w-full max-w-md flex-col items-center gap-3">
            {request.status === 'REJECTED' && request.rejectionReason ? (
              <Alert variant="destructive">
                <AlertTitle>반려 사유</AlertTitle>
                <AlertDescription>{request.rejectionReason}</AlertDescription>
              </Alert>
            ) : null}

            {errorMessage ? (
              <Alert variant="destructive">
                <AlertTitle>요청을 처리하지 못했습니다</AlertTitle>
                <AlertDescription>{errorMessage}</AlertDescription>
              </Alert>
            ) : null}

            {request.status === 'REJECTED' || request.status === 'REVOKED' ? (
              <Button
                type="button"
                size="lg"
                disabled={isRetrying}
                onClick={onRetry}
              >
                {isRetrying ? '요청 중…' : '다시 승인 요청하기'}
              </Button>
            ) : null}

            <Button
              type="button"
              variant="outline"
              disabled={isRetrying}
              onClick={onRefresh}
            >
              <RefreshCw />
              상태 새로고침
            </Button>

            {isAwaitingApproval ? (
              <Button asChild variant="ghost">
                <Link href={PENDING_PROFILE_EDIT_PATH}>
                  <UserPen />
                  이름·학과 고치기
                </Link>
              </Button>
            ) : null}
          </div>
        }
      />
    </div>
  );
}

export function StaffAccessRequestScreen({
  staffAccessRequestStatus,
  staffAccessRequestRejectionReason,
  onRefresh,
}: {
  readonly staffAccessRequestStatus: StaffAccessRequestStatus;
  readonly staffAccessRequestRejectionReason: string | null;
  readonly onRefresh: () => void;
}) {
  const request = useStaffRoleRequestMutation();
  return (
    <StaffAccessRequestStatusView
      request={{
        status: staffAccessRequestStatus,
        rejectionReason: staffAccessRequestRejectionReason,
      }}
      isRetrying={request.isPending}
      errorMessage={
        request.isError
          ? staffAccessRequestRetryFailureMessage(request.error)
          : null
      }
      onRefresh={() => {
        request.reset();
        onRefresh();
      }}
      onRetry={() => {
        if (!request.isPending)
          request.mutate(undefined, { onSuccess: onRefresh });
      }}
    />
  );
}
