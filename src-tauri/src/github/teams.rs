use secrecy::SecretString;
use serde::Deserialize;

use super::api_path::ApiPath;
use super::limits::RequestError;
use super::{GitHubClient, next_link};

const FIRST_PAGE: &str = "/user/teams?per_page=100";
const MAX_PAGES: usize = 20;

#[derive(Debug, Deserialize)]
struct Team {
    slug: String,
    organization: Organization,
}

#[derive(Debug, Deserialize)]
struct Organization {
    login: String,
}

/// Every team the user belongs to, as `org/slug` handles, following `Link: rel="next"`.
pub async fn fetch_team_handles(
    client: &GitHubClient,
    token: &SecretString,
) -> Result<Vec<String>, RequestError> {
    let mut handles = Vec::new();
    let mut path = ApiPath::fixed(FIRST_PAGE);
    for page in 1..=MAX_PAGES {
        let response = client
            .rest_get("TeamMemberships", &path, token, None)
            .await?;
        let teams: Vec<Team> = response.json()?;
        handles.extend(
            teams
                .into_iter()
                .map(|team| format!("{}/{}", team.organization.login, team.slug)),
        );
        match next_link(&response.headers) {
            Some(link) if page < MAX_PAGES => path = ApiPath::next_page(client, &link)?,
            _ => break,
        }
    }
    Ok(handles)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::github::test_support::mock_client;
    use serde_json::json;
    use wiremock::matchers::{method, path, query_param};
    use wiremock::{Mock, MockServer, ResponseTemplate};

    fn team(org: &str, slug: &str) -> serde_json::Value {
        json!({"id": 1, "slug": slug, "name": slug, "organization": {"login": org, "id": 2}})
    }

    #[tokio::test]
    async fn should_follow_next_links_and_return_org_slug_handles() {
        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/user/teams"))
            .and(query_param("page", "2"))
            .respond_with(ResponseTemplate::new(200).set_body_json(json!([team("b-org", "web")])))
            .expect(1)
            .mount(&server)
            .await;
        Mock::given(method("GET"))
            .and(path("/user/teams"))
            .and(query_param("per_page", "100"))
            .respond_with(
                ResponseTemplate::new(200)
                    .set_body_json(json!([team("a-org", "api")]))
                    .insert_header(
                        "link",
                        "<https://api.github.com/user/teams?per_page=100&page=2>; rel=\"next\"",
                    ),
            )
            .expect(1)
            .mount(&server)
            .await;
        let client = mock_client(&server.uri());
        let handles = fetch_team_handles(&client, &SecretString::from("ghp_mock"))
            .await
            .unwrap();
        assert_eq!(handles, vec!["a-org/api", "b-org/web"]);
    }
}
