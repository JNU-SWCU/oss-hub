'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { Button } from '@/components/ui/button';
import { useSession } from '@/features/auth/use-session';
import { GitHubSignInLink } from '@/features/auth/components/github-sign-in-link';
import { SignupForm } from '@/features/signup/components/signup-form';
import { useSignupContextQuery } from '@/features/signup/queries';
import { signupError } from '@/features/signup/signup-state';
import { roleHomePath } from '../_shell/role';
import { SessionError } from '../_shell/session-error';

export function SignupRoute() {
  const router = useRouter();
  const session = useSession();
  const member = session.status === 'authenticated';
  const context = useSignupContextQuery(
    session.status === 'anonymous' || session.status === 'error',
  );
  useEffect(() => {
    if (member) router.replace(roleHomePath());
  }, [member, router]);
  if (member) return null;
  if (context.isError) {
    if (signupError(context.error) === 'expired') {
      return (
        <div className="space-y-4">
          <p role="alert">
            가입 시간이 지났습니다. GitHub로 다시 로그인하세요.
          </p>
          <Button asChild>
            <GitHubSignInLink>GitHub로 로그인</GitHubSignInLink>
          </Button>
        </div>
      );
    }
    return <SessionError onRetry={() => void context.refetch()} />;
  }
  if (!context.data) return <p role="status">가입 정보를 확인하는 중…</p>;
  return (
    <SignupForm
      key={context.data.flowId}
      context={context.data}
      signIn={
        <GitHubSignInLink selectAccount>GitHub로 로그인</GitHubSignInLink>
      }
      onRefresh={async () => {
        await context.refetch();
      }}
    />
  );
}
