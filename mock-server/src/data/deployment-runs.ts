import type { MockNotification, MockThread } from './generate-inbox';

const RUN_ID_BASE = 33_000_000_000;
const SECOND_MS = 1000;
const REVIEW_TITLE = /^(\S+) requested your review to deploy to an environment$/;

/** The workflow run behind a deployment review request, with what GitHub answers about it. */
export interface MockDeploymentRun {
  actor: string;
  run: {
    id: number;
    name: string;
    run_number: number;
    run_attempt: number;
    status: 'waiting' | 'completed';
    html_url: string;
    created_at: string;
    updated_at: string;
  };
  jobs: { name: string; status: 'waiting' | 'completed'; created_at: string }[];
  pendingDeployments: { environment: { name: string }; current_user_can_approve: boolean }[];
  approvals: { environments: { name: string }[]; state: 'approved'; user: { login: string; type: 'User' | 'Bot' } }[];
}

const seconds = (date: number) => `${new Date(date).toISOString().slice(0, 19)}Z`;

/**
 * The run of one deployment review request. By notification id, the runs take turns: one waits for the user, one was approved, and
 * one only had a wait timer, so the app finds no environment for its request.
 */
function buildDeploymentRun({ id, repository, updated_at }: MockNotification, actor: string): MockDeploymentRun {
  const notifiedMs = Date.parse(updated_at);
  const number = Number(id) % 1_000_000_000;
  const waitingSince = seconds(notifiedMs - 25 * SECOND_MS);
  const turn = (['waiting', 'approved', 'timer'] as const)[number % 3];
  const waiting = turn === 'waiting';
  const environments = [{ name: waiting ? 'production' : 'staging' }];
  const timer = { environments, state: 'approved', user: { login: 'github-actions[bot]', type: 'Bot' } } as const;
  return {
    actor,
    run: {
      id: RUN_ID_BASE + number,
      name: 'Deploy website',
      run_number: (number % 400) + 1,
      run_attempt: 1,
      status: waiting ? 'waiting' : 'completed',
      html_url: `${repository.html_url}/actions/runs/${RUN_ID_BASE + number}`,
      created_at: seconds(notifiedMs - 400 * SECOND_MS),
      updated_at: waiting ? waitingSince : seconds(notifiedMs + 600 * SECOND_MS),
    },
    jobs: [
      { name: 'build', status: 'completed', created_at: seconds(notifiedMs - 395 * SECOND_MS) },
      { name: 'deploy', status: waiting ? 'waiting' : 'completed', created_at: waitingSince },
    ],
    pendingDeployments: waiting ? [{ environment: environments[0], current_user_can_approve: true }] : [],
    approvals: turn === 'approved' ? [{ environments, state: 'approved', user: { login: actor, type: 'User' } }, timer] : turn === 'timer' ? [timer] : [],
  };
}

/** The runs behind the deployment review requests of one repository. */
export function deploymentRunsOf(threads: MockThread[], fullName: string): MockDeploymentRun[] {
  return threads.flatMap(({ notification }) => {
    const actor = notification.subject.type === 'WorkflowRun' && notification.repository.full_name === fullName ? REVIEW_TITLE.exec(notification.subject.title)?.[1] : undefined;
    return actor === undefined ? [] : [buildDeploymentRun(notification, actor)];
  });
}
