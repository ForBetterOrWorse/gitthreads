//! Whether a merged pull request's head branch may be deleted. Every place that offers or counts
//! a deletion reads the branch through `HeadBranchFields` and asks `HeadBranchFacts::check`, so
//! the rule lives here once.

use serde::Deserialize;

/// The `RepositoryRuleType` of a ruleset rule that blocks deleting a ref.
const DELETION_RULE: &str = "DELETION";

/// A pull request's head branch. GitHub sends null once the branch is deleted.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadRef {
    pub id: String,
    pub name: String,
    /// The commit the branch points at.
    pub target: Option<Target>,
    /// The classic branch protection rule; null when none applies.
    pub ref_update_rule: Option<RefUpdateRule>,
    /// The rules of active repository and organization rulesets that apply to the branch.
    pub rules: Option<Rules>,
}

#[derive(Debug, Deserialize)]
pub struct Target {
    pub oid: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefUpdateRule {
    pub allows_deletions: bool,
}

#[derive(Debug, Deserialize)]
pub struct Rules {
    pub nodes: Option<Vec<Option<Rule>>>,
}

#[derive(Debug, Deserialize)]
pub struct Rule {
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadRepository {
    pub default_branch_ref: Option<BranchName>,
}

#[derive(Debug, Deserialize)]
pub struct BranchName {
    pub name: String,
}

impl HeadRef {
    /// Whether a rule blocks deleting the branch. A rule's exceptions (who may bypass it) do not
    /// count: a protected branch is not offered for deletion.
    fn is_protected(&self) -> bool {
        let classic = self
            .ref_update_rule
            .as_ref()
            .is_some_and(|rule| !rule.allows_deletions);
        let ruleset = self
            .rules
            .as_ref()
            .and_then(|rules| rules.nodes.as_ref())
            .is_some_and(|nodes| {
                nodes
                    .iter()
                    .flatten()
                    .any(|rule| rule.kind == DELETION_RULE)
            });
        classic || ruleset
    }
}

/// The pull request fields the head branch rule reads. An issue has none of them, so every field
/// may be absent.
#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeadBranchFields {
    #[serde(default)]
    pub head_ref_oid: Option<String>,
    #[serde(default)]
    pub head_ref: Option<HeadRef>,
    #[serde(default)]
    pub head_repository: Option<HeadRepository>,
}

impl HeadBranchFields {
    pub fn facts(&self) -> HeadBranchFacts<'_> {
        HeadBranchFacts {
            head_ref_oid: self.head_ref_oid.as_deref(),
            head_ref: self.head_ref.as_ref(),
            default_branch: self
                .head_repository
                .as_ref()
                .and_then(|repository| repository.default_branch_ref.as_ref())
                .map(|branch| branch.name.as_str()),
        }
    }
}

/// Why a head branch stays.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Keep {
    /// The branch no longer exists.
    Gone,
    /// The branch no longer points at the pull request's head commit.
    NewCommits,
    DefaultBranch,
    /// A branch protection rule or a ruleset forbids deleting it.
    Protected,
}

/// What GitHub said about a merged pull request's head branch.
#[derive(Debug, Clone, Copy)]
pub struct HeadBranchFacts<'a> {
    /// `headRefOid`: the pull request's head commit.
    pub head_ref_oid: Option<&'a str>,
    pub head_ref: Option<&'a HeadRef>,
    /// The name of the head repository's default branch.
    pub default_branch: Option<&'a str>,
}

impl<'a> HeadBranchFacts<'a> {
    /// The branch, when it can be deleted, or the first reason it stays.
    pub fn check(&self) -> Result<&'a HeadRef, Keep> {
        let head_ref = self.head_ref.ok_or(Keep::Gone)?;
        let tip = head_ref.target.as_ref().map(|target| target.oid.as_str());
        if tip.is_none() || self.head_ref_oid != tip {
            return Err(Keep::NewCommits);
        }
        if self.default_branch == Some(head_ref.name.as_str()) {
            return Err(Keep::DefaultBranch);
        }
        if head_ref.is_protected() {
            return Err(Keep::Protected);
        }
        Ok(head_ref)
    }

    pub fn deletable(&self) -> bool {
        self.check().is_ok()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    /// A deletable branch, with `overrides` merged over the `headBranch` fields.
    fn fields(overrides: Value) -> HeadBranchFields {
        let mut value = json!({
            "headRefOid": "abc",
            "headRef": {
                "id": "REF_1",
                "name": "feature",
                "target": {"oid": "abc"},
                "refUpdateRule": null,
                "rules": {"nodes": []},
            },
            "headRepository": {"defaultBranchRef": {"name": "main"}},
        });
        for (key, field) in overrides.as_object().unwrap() {
            value[key] = field.clone();
        }
        serde_json::from_value(value).unwrap()
    }

    fn with_head_ref(overrides: Value) -> Value {
        let mut head_ref = json!({
            "id": "REF_1", "name": "feature", "target": {"oid": "abc"},
            "refUpdateRule": null, "rules": {"nodes": []},
        });
        for (key, field) in overrides.as_object().unwrap() {
            head_ref[key] = field.clone();
        }
        json!({"headRef": head_ref})
    }

    #[test]
    fn should_decide_deletable_from_each_condition() {
        let cases = [
            ("all conditions hold", json!({}), Ok(())),
            ("no branch", json!({"headRef": null}), Err(Keep::Gone)),
            (
                "classic protection forbids deletion",
                with_head_ref(json!({"refUpdateRule": {"allowsDeletions": false}})),
                Err(Keep::Protected),
            ),
            (
                "classic protection allows deletion",
                with_head_ref(json!({"refUpdateRule": {"allowsDeletions": true}})),
                Ok(()),
            ),
            (
                "ruleset deletion rule",
                with_head_ref(json!({"rules": {"nodes": [
                    {"type": "NON_FAST_FORWARD"}, {"type": "DELETION"}
                ]}})),
                Err(Keep::Protected),
            ),
            (
                "ruleset without a deletion rule",
                with_head_ref(json!({"rules": {"nodes": [{"type": "NON_FAST_FORWARD"}]}})),
                Ok(()),
            ),
            (
                "new commits after the merge",
                with_head_ref(json!({"target": {"oid": "def"}})),
                Err(Keep::NewCommits),
            ),
            (
                "no tip",
                with_head_ref(json!({"target": null})),
                Err(Keep::NewCommits),
            ),
            (
                "default branch",
                with_head_ref(json!({"name": "main"})),
                Err(Keep::DefaultBranch),
            ),
            (
                "head branch in another repository",
                json!({"headRepository": {"nameWithOwner": "fork/repo", "defaultBranchRef": {"name": "main"}}}),
                Ok(()),
            ),
        ];
        for (label, overrides, expected) in cases {
            let fields = fields(overrides);
            assert_eq!(fields.facts().check().map(|_| ()), expected, "{label}");
            assert_eq!(fields.facts().deletable(), expected.is_ok(), "{label}");
        }
    }
}
