'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { useSessionRole, type SessionStatus } from './use-session-role';
import { hasStaffAudience, type MemberAccess } from './member-access';
import { ADMIN_SYSTEM_MENU, STAFF_MENU, STUDENT_MENU } from './role-menus';

const STUDENT_HOME: SessionEntry = {
  href: '/dashboard',
  label: STUDENT_MENU[0].label,
  compactLabel: '대시보드',
};
const STAFF_HOME: SessionEntry = {
  href: '/dashboard',
  label: STAFF_MENU[0].label,
  compactLabel: '대시보드',
};
const ADMIN_HOME: SessionEntry = {
  href: ADMIN_SYSTEM_MENU[0].href,
  label: ADMIN_SYSTEM_MENU[0].label,
  compactLabel: '관리',
};

interface SessionEntry {
  readonly href: string;
  readonly label: string;
  readonly compactLabel: string;
}

export function resolveSessionEntry(
  status: SessionStatus,
  access: MemberAccess | null,
  isProfileComplete: boolean,
): SessionEntry | null {
  switch (status) {
    case 'loading':
    case 'anonymous':

    case 'error':
      return null;

    case 'unassigned':
      return isProfileComplete
        ? {
            href: '/signup/pending',
            label: '승인 상태',
            compactLabel: '승인 상태',
          }
        : null;
    case 'assigned':
      if (!isProfileComplete) {
        return null;
      }

      if (access && hasStaffAudience(access)) return STAFF_HOME;
      if (access?.memberKind === 'STUDENT') return STUDENT_HOME;
      return access?.hasAdminAccess ? ADMIN_HOME : null;
    default: {
      const exhaustive: never = status;
      return exhaustive;
    }
  }
}

export function SessionEntryNavLink() {
  const session = useSessionRole();
  const { status, isProfileComplete } = session;
  const pathname = usePathname();

  if (status === 'assigned' && isProfileComplete) {
    return null;
  }
  const destination = resolveSessionEntry(status, session, isProfileComplete);

  if (!destination || destination.href === pathname) {
    return null;
  }

  return (
    <Button asChild variant="ghost">
      <Link href={destination.href} aria-label={destination.label}>
        <span className="sm:hidden">{destination.compactLabel}</span>
        <span className="hidden sm:inline">{destination.label}</span>
      </Link>
    </Button>
  );
}
