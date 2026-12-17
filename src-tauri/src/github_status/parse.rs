//! Parses the Statuspage summary. Only the fields GitThreads uses are declared, so
//! `scheduled_maintenances` and everything else is ignored.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Statuspage component ids for the services the app itself depends on.
const API_REQUESTS_ID: &str = "brv1bkgrwx7q";
const ISSUES_ID: &str = "kr09ddfgbfsf";
const PULL_REQUESTS_ID: &str = "hhtssxt0f5v2";
const APP_SERVICE_IDS: [&str; 3] = [API_REQUESTS_ID, ISSUES_ID, PULL_REQUESTS_ID];

const INCIDENT_URL_BASE: &str = "https://www.githubstatus.com/incidents/";

/// How well a service works, best to worst. `max()` of several states is the worst.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum ServiceState {
    Operational,
    Maintenance,
    Degraded,
    PartialOutage,
    MajorOutage,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Service {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub state: ServiceState,
    /// Whether an outage here breaks GitThreads itself.
    pub affects_app: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub enum IncidentStage {
    Investigating,
    Identified,
    Monitoring,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct Incident {
    pub id: String,
    pub name: String,
    pub stage: IncidentStage,
    pub impact: ServiceState,
    pub started_at: String,
    pub updated_at: String,
    pub updates: Vec<IncidentUpdate>,
    pub url: Option<String>,
    pub service_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct IncidentUpdate {
    pub stage: IncidentStage,
    pub body: String,
    pub display_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export, export_to = "../../src/ipc/bindings/")]
pub struct GithubStatus {
    pub overall: ServiceState,
    pub services: Vec<Service>,
    pub incidents: Vec<Incident>,
    /// Names of services the app depends on that are in a partial or major outage.
    pub app_outage: Vec<String>,
}

#[derive(Debug, thiserror::Error)]
pub enum ParseError {
    #[error("the status summary could not be read: {0}")]
    Json(#[from] serde_json::Error),
    #[error("an incident update has an empty body")]
    EmptyUpdateBody,
}

#[derive(Deserialize)]
struct Summary {
    status: RawStatus,
    components: Vec<RawComponent>,
    incidents: Vec<RawIncident>,
}

#[derive(Deserialize)]
struct RawStatus {
    indicator: Indicator,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Indicator {
    None,
    Minor,
    Major,
    Critical,
    Maintenance,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Impact {
    None,
    Minor,
    Major,
    Critical,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
enum ComponentStatus {
    Operational,
    UnderMaintenance,
    DegradedPerformance,
    PartialOutage,
    MajorOutage,
}

#[derive(Deserialize)]
struct RawComponent {
    id: String,
    name: String,
    description: Option<String>,
    status: ComponentStatus,
    position: i64,
    showcase: bool,
    group: bool,
}

#[derive(Deserialize)]
struct RawIncident {
    id: String,
    name: String,
    status: IncidentStage,
    impact: Impact,
    started_at: String,
    updated_at: String,
    incident_updates: Vec<RawUpdate>,
    components: Vec<RawIncidentComponent>,
}

#[derive(Deserialize)]
struct RawUpdate {
    status: IncidentStage,
    body: String,
    display_at: String,
}

#[derive(Deserialize)]
struct RawIncidentComponent {
    id: String,
}

impl From<Indicator> for ServiceState {
    fn from(indicator: Indicator) -> Self {
        match indicator {
            Indicator::None => Self::Operational,
            Indicator::Maintenance => Self::Maintenance,
            Indicator::Minor => Self::Degraded,
            Indicator::Major => Self::PartialOutage,
            Indicator::Critical => Self::MajorOutage,
        }
    }
}

impl From<Impact> for ServiceState {
    fn from(impact: Impact) -> Self {
        match impact {
            Impact::None => Self::Operational,
            Impact::Minor => Self::Degraded,
            Impact::Major => Self::PartialOutage,
            Impact::Critical => Self::MajorOutage,
        }
    }
}

impl From<ComponentStatus> for ServiceState {
    fn from(status: ComponentStatus) -> Self {
        match status {
            ComponentStatus::Operational => Self::Operational,
            ComponentStatus::UnderMaintenance => Self::Maintenance,
            ComponentStatus::DegradedPerformance => Self::Degraded,
            ComponentStatus::PartialOutage => Self::PartialOutage,
            ComponentStatus::MajorOutage => Self::MajorOutage,
        }
    }
}

pub fn parse(body: &str) -> Result<GithubStatus, ParseError> {
    let summary: Summary = serde_json::from_str(body)?;

    let mut listed: Vec<RawComponent> = summary
        .components
        .into_iter()
        .filter(|component| component.showcase && !component.group)
        .collect();
    listed.sort_by_key(|component| component.position);
    let services: Vec<Service> = listed
        .into_iter()
        .map(|component| Service {
            affects_app: APP_SERVICE_IDS.contains(&component.id.as_str()),
            id: component.id,
            name: component.name,
            description: component.description,
            state: component.status.into(),
        })
        .collect();

    let incidents: Vec<Incident> = summary
        .incidents
        .into_iter()
        .map(incident)
        .collect::<Result<_, _>>()?;

    let app_outage = services
        .iter()
        .filter(|service| {
            service.affects_app
                && matches!(
                    service.state,
                    ServiceState::PartialOutage | ServiceState::MajorOutage
                )
        })
        .map(|service| service.name.clone())
        .collect();

    // An incident can be open while the indicator still says "none".
    let overall = std::iter::once(ServiceState::from(summary.status.indicator))
        .chain(incidents.iter().map(|incident| incident.impact))
        .chain(services.iter().map(|service| service.state))
        .max()
        .expect("the indicator is always present");

    Ok(GithubStatus {
        overall,
        services,
        incidents,
        app_outage,
    })
}

fn incident(raw: RawIncident) -> Result<Incident, ParseError> {
    let updates = raw
        .incident_updates
        .into_iter()
        .map(|update| {
            let body = update.body.trim().to_owned();
            if body.is_empty() {
                return Err(ParseError::EmptyUpdateBody);
            }
            Ok(IncidentUpdate {
                stage: update.status,
                body,
                display_at: update.display_at,
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let url = is_plain_id(&raw.id).then(|| format!("{INCIDENT_URL_BASE}{}", raw.id));
    Ok(Incident {
        url,
        updates,
        service_ids: raw
            .components
            .into_iter()
            .map(|component| component.id)
            .collect(),
        id: raw.id,
        name: raw.name,
        stage: raw.status,
        impact: raw.impact.into(),
        started_at: raw.started_at,
        updated_at: raw.updated_at,
    })
}

/// Matches `^[a-z0-9]{1,32}$`. The id goes into a link, so nothing else gets through.
fn is_plain_id(id: &str) -> bool {
    (1..=32).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    const NORMAL: &str = include_str!("fixtures/normal.json");
    const INCIDENT: &str = include_str!("fixtures/incident.json");
    const SCHEDULED: &str = include_str!("fixtures/scheduled_maintenances.json");

    fn with_status(body: &str, id: &str, status: &str) -> String {
        let mut summary: serde_json::Value = serde_json::from_str(body).unwrap();
        let component = summary["components"]
            .as_array_mut()
            .unwrap()
            .iter_mut()
            .find(|component| component["id"] == id)
            .expect("component in fixture");
        component["status"] = status.into();
        summary.to_string()
    }

    #[test]
    fn should_parse_an_all_normal_response_in_position_order_without_the_filler_row() {
        let status = parse(NORMAL).unwrap();
        assert_eq!(status.overall, ServiceState::Operational);
        let names: Vec<&str> = status.services.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(
            names,
            [
                "Git Operations",
                "API Requests",
                "Issues",
                "Pull Requests",
                "Actions"
            ]
        );
        assert!(status.incidents.is_empty());
        assert!(status.app_outage.is_empty());
        let affects: Vec<bool> = status.services.iter().map(|s| s.affects_app).collect();
        assert_eq!(affects, [false, true, true, true, false]);
    }

    #[test]
    fn should_preserve_service_descriptions_and_nulls() {
        let status = serde_json::to_value(parse(NORMAL).unwrap()).unwrap();
        assert_eq!(
            status["services"][0]["description"],
            "Performance of git clones, pulls, pushes, and associated operations"
        );
        assert!(status["services"][1]["description"].is_null());
    }

    #[test]
    fn should_report_degraded_for_an_open_minor_incident_while_the_indicator_is_none() {
        let status = parse(INCIDENT).unwrap();
        assert_eq!(status.overall, ServiceState::Degraded);
        let incident = &status.incidents[0];
        assert_eq!(incident.stage, IncidentStage::Identified);
        assert_eq!(incident.impact, ServiceState::Degraded);
        assert_eq!(
            incident.updates,
            [
                IncidentUpdate {
                    stage: IncidentStage::Identified,
                    body: "We identified the issue.".into(),
                    display_at: "2026-12-16T21:10:00.000Z".into(),
                },
                IncidentUpdate {
                    stage: IncidentStage::Investigating,
                    body: "We are investigating.".into(),
                    display_at: "2026-12-16T21:00:00.000Z".into(),
                },
            ]
        );
        assert!(incident.service_ids.is_empty());
    }

    #[test]
    fn should_reject_an_incident_update_with_an_empty_body() {
        let body = INCIDENT.replace("  We identified the issue.  ", "   ");
        assert!(matches!(parse(&body), Err(ParseError::EmptyUpdateBody)));
    }

    #[test]
    fn should_list_an_app_service_outage_but_not_the_same_state_on_actions() {
        let pulls = with_status(NORMAL, "hhtssxt0f5v2", "partial_outage");
        let status = parse(&pulls).unwrap();
        assert_eq!(status.app_outage, ["Pull Requests"]);
        assert_eq!(status.overall, ServiceState::PartialOutage);

        let actions = with_status(NORMAL, "br0l2tvcx85d", "partial_outage");
        let status = parse(&actions).unwrap();
        assert!(status.app_outage.is_empty());
        assert_eq!(status.overall, ServiceState::PartialOutage);
    }

    #[test]
    fn should_ignore_scheduled_maintenances() {
        let status = parse(SCHEDULED).unwrap();
        assert!(status.incidents.is_empty());
        assert_eq!(status.overall, ServiceState::Operational);
    }

    #[test]
    fn should_link_only_incident_ids_made_of_lowercase_letters_and_digits() {
        let good = parse(INCIDENT).unwrap();
        assert_eq!(
            good.incidents[0].url.as_deref(),
            Some("https://www.githubstatus.com/incidents/abc123def456")
        );
        for bad in ["abc/../x", "ABC123", "abc 123", ""] {
            let body = INCIDENT.replace("abc123def456", bad);
            assert_eq!(parse(&body).unwrap().incidents[0].url, None, "{bad:?}");
        }
        let long = INCIDENT.replace("abc123def456", &"a".repeat(33));
        assert_eq!(parse(&long).unwrap().incidents[0].url, None);
    }

    #[test]
    fn should_fail_on_an_unknown_component_status() {
        let body = with_status(NORMAL, "br0l2tvcx85d", "on_fire");
        assert!(parse(&body).is_err());
    }
}
