import {
  buildProfile,
  buildRepository,
  buildRow,
  upsertUser,
} from './auth.repository.spec-support';

describe('AuthRepository OAuth account synchronization', () => {
  it('records a new signup without selecting a type or granting authority', async () => {
    const { repository, historyCreate, adminCreate } = buildRepository(
      buildRow(),
      { isNew: true },
    );
    const result = await upsertUser(repository, buildProfile());
    expect(result).toMatchObject({
      isNew: true,
      user: {
        memberKind: null,
        approvalStatus: 'NOT_REQUIRED',
        hasAdminAccess: false,
      },
    });
    const signupData: unknown = expect.objectContaining({
      userId: 'cuid-synthetic',
      event: 'SIGNED_UP',
      source: 'APPLICATION',
    });
    expect(historyCreate).toHaveBeenCalledWith({ data: signupData });
    expect(adminCreate).not.toHaveBeenCalled();
  });
  it('updates GitHub metadata without replacing the locally supplied name', async () => {
    const { repository, historyCreate } = buildRepository(
      buildRow({ name: 'Local name', type: 'STUDENT' }),
    );
    const result = await upsertUser(
      repository,
      buildProfile({ name: 'GitHub name', login: 'new-login' }),
    );
    expect(result.user).toMatchObject({
      name: 'Local name',
      nickname: 'new-login',
      memberKind: 'STUDENT',
    });
    expect(historyCreate).not.toHaveBeenCalled();
  });
  const githubEmail = 'github@example.test';
  const chosenEmail = 'chosen@example.test';
  it.each([
    ['fills a null notification email', null, githubEmail],
    ['preserves an existing notification email', chosenEmail, chosenEmail],
  ] as const)('%s on login', async (_label, notificationEmail, expected) => {
    const { repository, storedUser, update } = buildRepository(
      buildRow({ notificationEmail }),
    );
    const result = await upsertUser(
      repository,
      buildProfile({ email: githubEmail }),
    );
    expect(result.isNew).toBe(false);
    expect(update).toHaveBeenCalledTimes(1);
    expect(storedUser().notificationEmail).toBe(expected);
  });
});
