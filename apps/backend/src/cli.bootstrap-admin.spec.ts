import { runCli } from './cli';
import { AdminBootstrapSignupRequiredError } from './users/admin-bootstrap-signup-required.error';
import { AdminRepository } from './users/admin.repository';

jest.mock('./platform/prisma.service', () => ({
  PrismaService: class {
    $disconnect(): Promise<void> {
      return Promise.resolve();
    }
  },
}));

it.each([
  [new AdminBootstrapSignupRequiredError(), '먼저 /signup을 마쳐야 합니다'],
  [new Error('synthetic internal details'), 'Administrator bootstrap failed.'],
])(
  'prints only the classified bootstrap guidance for %p',
  async (error, message) => {
    const exitCode = process.exitCode;
    const bootstrap = jest
      .spyOn(AdminRepository.prototype, 'bootstrap')
      .mockRejectedValue(error);
    const stderr = jest.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      await runCli(['bootstrap-admin', '123', 'change:123']);
      expect(bootstrap).toHaveBeenCalledWith({
        githubId: 123n,
        operatorReceipt: 'change:123',
      });
      expect(stderr).toHaveBeenCalledWith(`${message}\n`);
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = exitCode;
      jest.restoreAllMocks();
    }
  },
);
