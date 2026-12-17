import { ArrowLeftIcon, CheckIcon } from '@primer/octicons-react';
import { Banner, Heading, IconButton, Label, Stack } from '@primer/react';
import { useEffect, useRef } from 'react';
import type { Incident } from '../../ipc/bindings/Incident';
import type { IncidentStage } from '../../ipc/bindings/IncidentStage';
import { openLink, refreshGithubStatus } from '../../ipc/commands';
import { selectIsUnknown, useGithubStatusStore } from '../../store/github-status-store';
import { useViewStore } from '../../store/view-store';
import { BannerSlot } from '../app-shell/banner-slot';
import { formatDate, formatTime } from '../app-shell/format-time';
import { ExternalButton } from '../external-button';
import { MissingContent } from '../feedback/missing-content';
import { describeStatusState, type StatusState } from './state-display';
import styles from './github-status-page.module.css';

const STATUS_PAGE_URL = 'https://www.githubstatus.com';

/** Named the way the account menu names each screen. */
const BACK_LABELS = { inbox: 'Back to inbox', news: 'Back to GitHub news' } as const;

const STAGE_LABELS: Record<IncidentStage, string> = { investigating: 'Investigating', identified: 'Identified', monitoring: 'Monitoring' };

/** The state's icon with its name beside it, so color is never the only signal. */
function StateLabel({ state, pill = false }: { state: StatusState; pill?: boolean }) {
  const { icon: Icon, className, label } = describeStatusState(state);
  const content = (
    <span className={styles.state}>
      <span className={className} aria-hidden="true">
        <Icon />
      </span>
      {label}
    </span>
  );
  return pill ? <Label className={`${styles.serviceState} ${className}`}>{content}</Label> : content;
}

function IncidentItem({ incident }: { incident: Incident }) {
  const { url } = incident;
  return (
    <li className={styles.incident}>
      <Stack gap="condensed">
        <Heading as="h3" variant="small">
          {incident.name}
        </Heading>
        <div className={styles.details}>
          <StateLabel state={incident.impact} />
          <span>{STAGE_LABELS[incident.stage]}</span>
          <span>{`Started ${formatDate(incident.startedAt)} at ${formatTime(incident.startedAt)}`}</span>
        </div>
        {incident.latestUpdate !== null && <p className={styles.update}>{incident.latestUpdate}</p>}
        {url !== null && (
          <div>
            <ExternalButton size="small" onClick={() => void openLink(url)}>
              Read more on githubstatus.com
            </ExternalButton>
          </div>
        )}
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
          <IconButton icon={ArrowLeftIcon} aria-label={BACK_LABELS[returnScreen]} variant="invisible" onClick={onBack} />
          <Heading as="h1" variant="medium" ref={headingRef} tabIndex={-1} className={styles.heading}>
            GitHub status
          </Heading>
          {check?.checkedAt != null && <span className={styles.checked}>{`Checked at ${formatTime(check.checkedAt)}`}</span>}
          <ExternalButton className={styles.open} onClick={() => void openLink(STATUS_PAGE_URL)}>
            Open githubstatus.com
          </ExternalButton>
        </Stack>
      </header>
      <main className={styles.content}>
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
                  <Heading as="h2" variant="medium" id="incidents-heading">
                    Open incidents
                  </Heading>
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
                <Heading as="h2" variant="medium" id="services-heading">
                  Services
                </Heading>
                <ul className={styles.services}>
                  {status.services.map((service) => (
                    <li key={service.id} className={styles.service}>
                      <span className={styles.serviceName}>{service.name}</span>
                      <StateLabel state={service.state} pill />
                      {service.description !== null && <p className={styles.serviceDescription}>{service.description}</p>}
                    </li>
                  ))}
                </ul>
              </Stack>
            </section>
          </Stack>
        )}
      </main>
    </div>
  );
}
