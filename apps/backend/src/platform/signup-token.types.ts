export type SignupIdentity = {
  githubId: string;
  login: string;
  name: string | null;
  email: string | null;
  avatarUrl: string | null;
  accessToken: string;
} & ({ mode: 'NEW' } | { mode: 'REENTRY'; uid: string; sv: number });

export type SignupContext = SignupIdentity & { fid: string; exp: number };
