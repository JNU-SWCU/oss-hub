'use client';

import { RoleGate } from '../_shell/role-gate';
import {
  isSettingsOpenForStaffAwaitingRole,
  SETTINGS_ALLOWED_SURFACES,
} from './settings-access';
import { SettingsStaffApprovalNotice } from './settings-staff-approval-notice';
import { SettingsRoute } from './settings-route';

export default function SettingsPage() {
  return (
    <RoleGate
      allow={SETTINGS_ALLOWED_SURFACES}
      unassignedAccess={isSettingsOpenForStaffAwaitingRole}
      unassignedNotice={<SettingsStaffApprovalNotice />}
    >
      <SettingsRoute />
    </RoleGate>
  );
}
