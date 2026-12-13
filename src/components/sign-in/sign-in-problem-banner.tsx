import { Banner } from '@primer/react';
import { describeSignInProblem, type SignInProblem } from '../feedback/github-errors';

/** The banner at the top of the sign-in screen for a failure that is about GitHub or the connection, not the token. */
export function SignInProblemBanner({ problem }: { problem: SignInProblem | null }) {
  if (problem === null) {
    return null;
  }
  const message = describeSignInProblem(problem);
  return (
    <Banner title={message.title} hideTitle variant={message.variant}>
      <Banner.Description>{message.text}</Banner.Description>
    </Banner>
  );
}
