import { http, HttpResponse, type RequestHandler } from 'msw';
import type { GithubStatusState, MockState } from '../mock-state';

const PAGE_ID = 'kctbh9vrtdwd';
const MINUTE_MS = 60_000;

type ComponentStatus = 'operational' | 'degraded_performance' | 'partial_outage' | 'major_outage' | 'under_maintenance';
type Impact = 'minor' | 'major' | 'critical';
type Indicator = 'none' | Impact | 'maintenance';

interface ComponentDefinition {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
  startDate: string | null;
}

// The component list of githubstatus.com, in its order. The app relies on the ids of API Requests, Issues, and Pull Requests.
const COMPONENTS: ComponentDefinition[] = [
  { id: '8l4ygp009s5s', name: 'Git Operations', description: 'Performance of git clones, pulls, pushes, and associated operations', createdAt: '2017-01-31T20:05:05.370Z', startDate: null },
  { id: '4230lsnqdsld', name: 'Webhooks', description: 'Real time HTTP callbacks of user-generated and system events', createdAt: '2019-11-13T18:00:24.256Z', startDate: null },
  { id: '0l2p9nhqnxpd', name: 'Visit www.githubstatus.com for more information', description: null, createdAt: '2018-12-05T19:39:40.838Z', startDate: null },
  { id: 'brv1bkgrwx7q', name: 'API Requests', description: 'Requests for GitHub APIs', createdAt: '2017-01-31T20:01:46.621Z', startDate: null },
  { id: 'kr09ddfgbfsf', name: 'Issues', description: 'Requests for Issues on GitHub.com', createdAt: '2017-01-31T20:01:46.638Z', startDate: null },
  { id: 'hhtssxt0f5v2', name: 'Pull Requests', description: 'Requests for Pull Requests on GitHub.com', createdAt: '2020-09-02T15:39:06.329Z', startDate: null },
  { id: 'br0l2tvcx85d', name: 'Actions', description: 'Workflows, Compute and Orchestration for GitHub Actions', createdAt: '2019-11-13T18:02:19.432Z', startDate: null },
  { id: 'st3j38cctv9l', name: 'Packages', description: 'API requests and webhook delivery for GitHub Packages', createdAt: '2019-11-13T18:02:40.064Z', startDate: null },
  { id: 'vg70hn9s2tyj', name: 'Pages', description: 'Frontend application and API servers for Pages builds', createdAt: '2017-01-31T20:04:33.923Z', startDate: null },
  { id: 'pjmpxvq2cmr2', name: 'Copilot', description: null, createdAt: '2022-06-21T16:04:33.017Z', startDate: '2022-06-21' },
  { id: 'h2ftsgbw7kmk', name: 'Codespaces', description: 'Orchestration and Compute for GitHub Codespaces', createdAt: '2021-08-11T16:02:09.505Z', startDate: '2021-08-11' },
  { id: 'cnnb39dkkk82', name: 'Copilot AI Model Providers', description: null, createdAt: '2026-04-17T12:33:08.827Z', startDate: '2026-04-17' },
];

interface IncidentDefinition {
  id: string;
  name: string;
  impact: Impact;
  /** Ids of the components the incident names. Empty for an incident GitHub lists under no component. */
  componentIds: string[];
  body: string;
}

interface StatusDefinition {
  indicator: Indicator;
  description: string;
  statuses: Record<string, ComponentStatus>;
  incidents?: IncidentDefinition[];
}

const ACTIONS = 'br0l2tvcx85d';
const PULL_REQUESTS = 'hhtssxt0f5v2';
const API_REQUESTS = 'brv1bkgrwx7q';
const CODESPACES = 'h2ftsgbw7kmk';

const DEFINITIONS: Record<Exclude<GithubStatusState, 'down'>, StatusDefinition> = {
  normal: { indicator: 'none', description: 'All Systems Operational', statuses: {} },
  'degraded-actions': {
    indicator: 'minor',
    description: 'Minor Service Outage',
    statuses: { [ACTIONS]: 'degraded_performance' },
    incidents: [{ id: 'x4m2q9vn7c1d', name: 'Incident with Actions', impact: 'minor', componentIds: [ACTIONS], body: 'We are investigating reports of degraded performance for Actions.' }],
  },
  'incident-unlisted': {
    indicator: 'none',
    description: 'All Systems Operational',
    statuses: {},
    incidents: [{ id: 'k8t3w5zr2h6b', name: 'Disruption with some GitHub services', impact: 'minor', componentIds: [], body: 'We are investigating reports of degraded performance for some GitHub services.' }],
  },
  'partial-pulls': {
    indicator: 'major',
    description: 'Partial System Outage',
    statuses: { [PULL_REQUESTS]: 'partial_outage' },
    incidents: [{ id: 'p7d1n4ys9e3f', name: 'Incident with Pull Requests', impact: 'major', componentIds: [PULL_REQUESTS], body: 'We are investigating reports of degraded performance for Pull Requests.' }],
  },
  'major-api': {
    indicator: 'critical',
    description: 'Major Service Outage',
    statuses: { [API_REQUESTS]: 'major_outage' },
    incidents: [{ id: 'z2b6c8qj4m0a', name: 'Disruption with GitHub API Requests', impact: 'critical', componentIds: [API_REQUESTS], body: 'API Requests are failing for most users. We are investigating.' }],
  },
  'two-incidents': {
    indicator: 'major',
    description: 'Partial System Outage',
    statuses: { [PULL_REQUESTS]: 'partial_outage' },
    incidents: [
      { id: 'p7d1n4ys9e3f', name: 'Incident with Pull Requests', impact: 'major', componentIds: [PULL_REQUESTS], body: 'We are investigating reports of degraded performance for Pull Requests.' },
      { id: 'k8t3w5zr2h6b', name: 'Disruption with some GitHub services', impact: 'minor', componentIds: [], body: 'We are investigating reports of degraded performance for some GitHub services.' },
    ],
  },
  maintenance: { indicator: 'maintenance', description: 'Service Under Maintenance', statuses: { [CODESPACES]: 'under_maintenance' } },
};

function isoAgo(now: number, minutes: number): string {
  return new Date(now - minutes * MINUTE_MS).toISOString();
}

function renderComponent(definition: ComponentDefinition, position: number, status: ComponentStatus, now: number) {
  return {
    id: definition.id,
    name: definition.name,
    status,
    created_at: definition.createdAt,
    updated_at: status === 'operational' ? definition.createdAt : isoAgo(now, 20),
    position,
    description: definition.description,
    showcase: definition.description !== null || definition.startDate !== null,
    start_date: definition.startDate,
    group_id: null,
    page_id: PAGE_ID,
    group: false,
    only_show_if_degraded: false,
  };
}

function renderIncident(definition: IncidentDefinition, components: ReturnType<typeof renderComponent>[], now: number) {
  const startedAt = isoAgo(now, 20);
  const updatedAt = isoAgo(now, 5);
  const identifiedAt = isoAgo(now, 10);
  const named = components.filter((component) => definition.componentIds.includes(component.id));
  return {
    id: definition.id,
    name: definition.name,
    status: 'monitoring',
    created_at: startedAt,
    updated_at: updatedAt,
    monitoring_at: updatedAt,
    resolved_at: null,
    impact: definition.impact,
    shortlink: `https://stspg.io/${definition.id.slice(0, 4)}`,
    started_at: startedAt,
    page_id: PAGE_ID,
    incident_updates: [
      {
        id: `${definition.id.slice(0, 11)}3`,
        status: 'monitoring',
        body: 'A fix has been implemented and we are monitoring the results.',
        incident_id: definition.id,
        created_at: updatedAt,
        updated_at: updatedAt,
        display_at: updatedAt,
        affected_components: named.map((component) => ({ code: component.id, name: component.name, old_status: 'operational', new_status: component.status })),
        deliver_notifications: true,
        custom_tweet: null,
        tweet_id: null,
      },
      {
        id: `${definition.id.slice(0, 11)}2`,
        status: 'identified',
        body: 'We identified the issue and are working on a fix.',
        incident_id: definition.id,
        created_at: identifiedAt,
        updated_at: identifiedAt,
        display_at: identifiedAt,
        affected_components: named.map((component) => ({ code: component.id, name: component.name, old_status: 'operational', new_status: component.status })),
        deliver_notifications: true,
        custom_tweet: null,
        tweet_id: null,
      },
      {
        id: `${definition.id.slice(0, 11)}1`,
        status: 'investigating',
        body: definition.body,
        incident_id: definition.id,
        created_at: startedAt,
        updated_at: startedAt,
        display_at: startedAt,
        affected_components: named.map((component) => ({ code: component.id, name: component.name, old_status: 'operational', new_status: component.status })),
        deliver_notifications: true,
        custom_tweet: null,
        tweet_id: null,
      },
    ],
    components: named,
  };
}

/** Statuspage's `summary.json` for a state other than `down`. Times are relative to `now` so incidents look current. */
function renderSummary(state: Exclude<GithubStatusState, 'down'>, now: number) {
  const definition = DEFINITIONS[state];
  const components = COMPONENTS.map((component, index) => renderComponent(component, index + 1, definition.statuses[component.id] ?? 'operational', now));
  return {
    page: { id: PAGE_ID, name: 'GitHub', url: 'https://www.githubstatus.com', time_zone: 'Etc/UTC', updated_at: isoAgo(now, 1) },
    components,
    incidents: (definition.incidents ?? []).map((incident) => renderIncident(incident, components, now)),
    scheduled_maintenances: [],
    status: { indicator: definition.indicator, description: definition.description },
  };
}

/** GitHub's status summary, in the state the control route set. `down` answers 503 with no body, like an outage of the status site. */
export function createGithubStatusHandlers(state: MockState): RequestHandler[] {
  return [
    http.get('/github-status/summary.json', () => {
      if (state.githubStatus === 'down') {
        return new HttpResponse(null, { status: 503 });
      }
      return HttpResponse.json(renderSummary(state.githubStatus, Date.now()));
    }),
  ];
}
