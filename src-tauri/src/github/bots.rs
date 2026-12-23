use secrecy::SecretString;

use super::GitHubClient;
use super::api_path::ApiPath;
use super::limits::RequestError;
use super::rest::RestResponse;
use crate::dto::{BotLookup, normalize_bot_login};

/// Asks GitHub whether `login` (already validated) is a bot account. It sends one request and
/// never retries: the user is typing, and the next pause asks again.
pub async fn look_up_bot(client: &GitHubClient, token: &SecretString, login: &str) -> BotLookup {
    let response = match ApiPath::bot_account(login) {
        Ok(path) => client.rest_get("BotLookup", &path, token, None).await,
        Err(error) => Err(error),
    };
    read_lookup(&response)
}

#[derive(serde::Deserialize)]
struct Account {
    login: String,
    avatar_url: String,
    #[serde(rename = "type")]
    kind: String,
}

/// A bot account is `Found`. A missing account, or one that is not a bot, is `NotFound`. Any
/// other outcome is `Unavailable`.
fn read_lookup(result: &Result<RestResponse, RequestError>) -> BotLookup {
    match result {
        Ok(response) if response.status == 200 => match response.json::<Account>() {
            Ok(account) if account.kind == "Bot" => BotLookup::Found {
                login: normalize_bot_login(&account.login),
                avatar_url: account.avatar_url,
            },
            Ok(_) => BotLookup::NotFound,
            Err(_) => BotLookup::Unavailable,
        },
        Err(RequestError::NotFound) => BotLookup::NotFound,
        Ok(response) if response.status == 404 => BotLookup::NotFound,
        _ => BotLookup::Unavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::diagnostics::event::OfflineCause;
    use reqwest::header::HeaderMap;

    fn ok(status: u16, body: &str) -> Result<RestResponse, RequestError> {
        Ok(RestResponse {
            op: "Test",
            status,
            headers: HeaderMap::new(),
            body: body.to_owned(),
        })
    }

    #[test]
    fn should_read_a_lookup_answer() {
        let found = |login: &str, avatar_url: &str| BotLookup::Found {
            login: login.to_owned(),
            avatar_url: avatar_url.to_owned(),
        };
        let cases = [
            (
                ok(
                    200,
                    r#"{"login":"Dependabot[bot]","avatar_url":"https://avatars.githubusercontent.com/in/29110?v=4","type":"Bot"}"#,
                ),
                found(
                    "dependabot",
                    "https://avatars.githubusercontent.com/in/29110?v=4",
                ),
            ),
            (
                ok(
                    200,
                    r#"{"login":"octocat","avatar_url":"https://avatars.githubusercontent.com/u/583231?v=4","type":"User"}"#,
                ),
                BotLookup::NotFound,
            ),
            (Err(RequestError::NotFound), BotLookup::NotFound),
            (ok(200, "not json"), BotLookup::Unavailable),
            (
                Err(RequestError::Http {
                    status: 502,
                    message: "bad gateway".to_owned(),
                }),
                BotLookup::Unavailable,
            ),
            (
                Err(RequestError::Offline(OfflineCause::Connect)),
                BotLookup::Unavailable,
            ),
            (Err(RequestError::Unauthorized), BotLookup::Unavailable),
        ];
        for (result, expected) in cases {
            assert_eq!(read_lookup(&result), expected, "{result:?}");
        }
    }
}
