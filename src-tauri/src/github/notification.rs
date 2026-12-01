use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct Notification {
    pub id: String,
    pub unread: bool,
    pub reason: String,
    pub updated_at: String,
    pub last_read_at: Option<String>,
    pub subject: NotificationSubject,
    pub repository: NotificationRepository,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct NotificationSubject {
    pub title: String,
    pub url: Option<String>,
    pub latest_comment_url: Option<String>,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct NotificationRepository {
    pub name: String,
    pub full_name: String,
    pub private: bool,
    pub html_url: String,
    pub owner: NotificationOwner,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct NotificationOwner {
    pub login: String,
    pub avatar_url: String,
    /// `User` or `Organization`.
    #[serde(rename = "type")]
    pub kind: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE: &str = r#"{
      "id": "1234567890",
      "unread": true,
      "reason": "review_requested",
      "updated_at": "2026-11-16T06:30:00Z",
      "last_read_at": null,
      "subject": {
        "title": "Fix the thing",
        "url": "https://api.github.com/repos/octo-org/octo-repo/pulls/42",
        "latest_comment_url": "https://api.github.com/repos/octo-org/octo-repo/issues/comments/987",
        "type": "PullRequest"
      },
      "repository": {
        "id": 1,
        "node_id": "R_xxx",
        "name": "octo-repo",
        "full_name": "octo-org/octo-repo",
        "private": true,
        "html_url": "https://github.com/octo-org/octo-repo",
        "description": null,
        "fork": false,
        "owner": { "login": "octo-org", "id": 2, "type": "Organization", "avatar_url": "https://avatars.githubusercontent.com/u/2?v=4", "html_url": "https://github.com/octo-org" }
      },
      "url": "https://api.github.com/notifications/threads/1234567890",
      "subscription_url": "https://api.github.com/notifications/threads/1234567890/subscription"
    }"#;

    #[test]
    fn should_deserialize_a_notification_and_ignore_unknown_fields() {
        let notification: Notification = serde_json::from_str(SAMPLE).unwrap();
        assert_eq!(notification.id, "1234567890");
        assert!(notification.unread);
        assert_eq!(notification.reason, "review_requested");
        assert_eq!(notification.last_read_at, None);
        assert_eq!(notification.subject.kind, "PullRequest");
        assert_eq!(
            notification.subject.url.as_deref(),
            Some("https://api.github.com/repos/octo-org/octo-repo/pulls/42")
        );
        assert_eq!(notification.repository.full_name, "octo-org/octo-repo");
        assert!(notification.repository.private);
        assert_eq!(notification.repository.owner.login, "octo-org");
        assert_eq!(notification.repository.owner.kind, "Organization");
    }

    #[test]
    fn should_deserialize_null_subject_urls() {
        let json = SAMPLE
            .replace(
                r#""url": "https://api.github.com/repos/octo-org/octo-repo/pulls/42""#,
                r#""url": null"#,
            )
            .replace(
                r#""latest_comment_url": "https://api.github.com/repos/octo-org/octo-repo/issues/comments/987""#,
                r#""latest_comment_url": null"#,
            )
            .replace(r#""last_read_at": null"#, r#""last_read_at": "2026-11-16T06:00:00Z""#);
        let notification: Notification = serde_json::from_str(&json).unwrap();
        assert_eq!(notification.subject.url, None);
        assert_eq!(notification.subject.latest_comment_url, None);
        assert_eq!(
            notification.last_read_at.as_deref(),
            Some("2026-11-16T06:00:00Z")
        );
    }
}
