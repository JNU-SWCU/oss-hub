import type { ReactNode } from 'react';

export function SignupTitle({ children }: { readonly children: ReactNode }) {
  return (
    <h1 className="font-heading text-3xl leading-tight font-extrabold tracking-tight text-balance text-cosmos-copy sm:text-4xl">
      {children}
    </h1>
  );
}

export const signupPrimaryClassName =
  'bg-cosmos-copy text-primary hover:bg-cosmos-copy/90';
