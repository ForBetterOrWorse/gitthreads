import { AlertFillIcon, CheckCircleFillIcon, CircleSlashIcon, ToolsIcon, XCircleFillIcon } from '@primer/octicons-react';
import type { ComponentType } from 'react';
import type { ServiceState } from '../../ipc/bindings/ServiceState';
import styles from './state-display.module.css';

/** The overall state is `unknown` when there is no good check or the last one is stale. */
export type StatusState = ServiceState | 'unknown';

type StateDisplay = {
  icon: ComponentType;
  /** Colors the icon. */
  className: string;
  /** The state's name, shown beside its icon. */
  label: string;
  /** Says the state in the footer button's tooltip. */
  summary: string;
};

const DISPLAYS: Record<StatusState, StateDisplay> = {
  operational: { icon: CheckCircleFillIcon, className: styles.normal, label: 'Operational', summary: 'All systems normal' },
  maintenance: { icon: ToolsIcon, className: styles.maintenance, label: 'Under maintenance', summary: 'Under maintenance' },
  degraded: { icon: AlertFillIcon, className: styles.degraded, label: 'Degraded performance', summary: 'Degraded performance' },
  partialOutage: { icon: AlertFillIcon, className: styles.partialOutage, label: 'Partial outage', summary: 'Partial outage' },
  majorOutage: { icon: XCircleFillIcon, className: styles.majorOutage, label: 'Major outage', summary: 'Major outage' },
  unknown: { icon: CircleSlashIcon, className: styles.unknown, label: 'Unknown', summary: "Couldn't check GitHub status" },
};

/** The icon, color class, and wording for a state, shared by the footer button, the status page, and the banner. */
export function describeStatusState(state: StatusState): StateDisplay {
  return DISPLAYS[state];
}
