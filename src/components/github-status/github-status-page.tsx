import { ArrowLeftIcon, CheckIcon } from '@primer/octicons-react';
import { Banner, IconButton, Stack, Tooltip } from '@primer/react';
import { useEffect, useRef } from 'react';
import { backShortcut } from '../../hooks/use-back-shortcut';
import type { Incident } from '../../ipc/bindings/Incident';
import type { ServiceState } from '../../ipc/bindings/ServiceState';
import type { UpdateStage } from '../../ipc/bindings/UpdateStage';
import { refreshGithubStatus } from '../../ipc/commands';
import { selectIsUnknown, useGithubStatusStore } from '../../store/github-status-store';
import { useViewStore } from '../../store/view-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { formatDateTime, formatTime } from '../app-shell/format-time';
import { ExternalButton } from '../external-button';
import { MissingContent } from '../feedback/missing-content';
import { ScrollContent } from '../scroll-content/scroll-content';
import { Title } from '../title';
import { describeStatusState } from './state-display';
import styles from './github-status-page.module.css';

const STATUS_PAGE_URL = 'https://www.githubstatus.com';

/** Named the way the account menu names each screen. */
const BACK_LABELS = { inbox: 'Back to inbox', news: 'Back to GitHub news' } as const;

const STAGE_LABELS: Record<UpdateStage, string> = { investigating: 'Investigating', identified: 'Identified', monitoring: 'Monitoring', resolved: 'Resolved', postmortem: 'Postmortem' };
const IMPACT_CLASSES: Record<ServiceState, string> = {
  operational: styles.impactOperational,
  maintenance: styles.impactMaintenance,
  degraded: styles.impactDegraded,
  partialOutage: styles.impactPartialOutage,
  majorOutage: styles.impactMajorOutage,
};

type ServiceStateIconProps = {
  serviceName: string;
  state: ServiceState;
};

/** The state's icon, with its name in a tooltip. It is a button, although pressing it does nothing, so the keyboard can reach the tooltip. */
function ServiceStateIcon({ serviceName, state }: ServiceStateIconProps) {
  const { icon: Icon, className, label } = describeStatusState(state);

  return (
    <Tooltip text={label} direction="n">
      <button type="button" aria-label={serviceName} className={`${styles.serviceState} ${className}`}>
        <Icon size={20} />
      </button>
    </Tooltip>
  );
}

function IncidentItem({ incident }: { incident: Incident }) {
  const { icon: ImpactIcon, label: impactLabel } = describeStatusState(incident.impact);

  return (
    <li className={IMPACT_CLASSES[incident.impact]}>
      <Stack as="article" gap="none" className={styles.incidentCard}>
        <Stack as="header" direction="horizontal" align="center" wrap="wrap" gap="normal" padding="normal" className={styles.incidentHeader}>
          <Title level="section" as="h3" className={styles.incidentTitle}>
            {/* The header color shows the impact, so the icon names it for screen readers. */}
            <ImpactIcon aria-label={impactLabel} />
            <span>{incident.name}</span>
          </Title>
        </Stack>
        <Stack gap="none" padding="spacious">
          <Stack as="ul" gap="spacious" padding="none" className={styles.updates}>
            {incident.updates.map((update, index) => (
              <Stack as="li" key={`${update.displayAt}-${index}`} gap="condensed">
                <p className={styles.updateText}>
                  <span className={styles.updateStage}>{STAGE_LABELS[update.stage]}</span> - {update.body}
                </p>
                <time className={styles.updateTimestamp} dateTime={update.displayAt}>
                  {formatDateTime(update.displayAt)}
                </time>
              </Stack>
            ))}
          </Stack>
        </Stack>
      </Stack>
    </li>
  );
}

type GithubStatusPageProps = {
  /** The Back button. The caller closes the page and moves focus. */
  onBack: () => void;
};

export function GithubStatusPage({ onBack }: GithubStatusPageProps) {
  const check = useGithubStatusStore((state) => state.check);
  const unknown = useGithubStatusStore(selectIsUnknown);
  const returnScreen = useViewStore((state) => state.statusReturnScreen);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The page keeps showing a stale check, under a warning, rather than nothing.
  const status = check?.status ?? null;

  // The screen that held focus is hidden behind the page, so focus starts at the page heading.
  useEffect(() => {
    headingRef.current?.focus();
  }, []);

  useEffect(() => {
    void refreshGithubStatus();
  }, []);

  return (
    <div className={styles.page}>
      <header className={styles.header}>
        <Stack direction="horizontal" align="center" gap="condensed" wrap="wrap">
          <IconButton icon={ArrowLeftIcon} aria-label={BACK_LABELS[returnScreen]} description={BACK_LABELS[returnScreen]} variant="invisible" keybindingHint={backShortcut()} onClick={onBack} />
          <Title level="page" as="h1" ref={headingRef} tabIndex={-1} className={styles.heading}>
            GitHub status
          </Title>
          {check !== null && <span className={styles.checked}>{`Checked at ${formatTime(check.checkedAt)}`}</span>}
          <ExternalButton className={styles.open} link={{ url: STATUS_PAGE_URL }}>
            Open githubstatus.com
          </ExternalButton>
        </Stack>
      </header>
      <main className={styles.content}>
        <ScrollContent>
          {status === null ? (
            <MissingContent title="Couldn't check GitHub status." />
          ) : (
            <Stack gap="spacious" className={styles.sections}>
              <BannerSlot>
                {unknown ? (
                  <Banner title="Out of date" hideTitle variant="warning" tabIndex={-1}>
                    <Banner.Description>This status may be out of date.</Banner.Description>
                  </Banner>
                ) : status.overall === 'operational' ? (
                  <Stack direction="horizontal" align="center" gap="condensed" padding="normal" className={styles.statusBanner}>
                    <CheckIcon aria-hidden="true" />
                    <span>All systems operational</span>
                  </Stack>
                ) : null}
              </BannerSlot>
              {status.incidents.length > 0 && (
                <section aria-labelledby="incidents-heading">
                  <Stack gap="normal">
                    <Title level="section" as="h2" id="incidents-heading">
                      Open incidents
                    </Title>
                    <ul className={styles.list}>
                      {status.incidents.map((incident) => (
                        <IncidentItem key={incident.id} incident={incident} />
                      ))}
                    </ul>
                  </Stack>
                </section>
              )}
              <section aria-labelledby="services-heading">
                <Stack gap="normal">
                  <Title level="section" as="h2" id="services-heading">
                    Services
                  </Title>
                  <ul className={styles.services}>
                    {status.services.map((service) => (
                      <li key={service.id} className={styles.service}>
                        <span className={styles.serviceName}>{service.name}</span>
                        <ServiceStateIcon serviceName={service.name} state={service.state} />
                        {service.description !== null && <p className={styles.serviceDescription}>{service.description}</p>}
                      </li>
                    ))}
                  </ul>
                </Stack>
              </section>
            </Stack>
          )}
        </ScrollContent>
      </main>
    </div>
  );
}
