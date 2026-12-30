use crate::dto::{
    AutoDoneFilterAuthor, AutoDoneFilterAuthorName, AutoDoneFilterAuthorValue,
    AutoDoneFilterCondition, AutoDoneFilterConditions, AutoDoneFilterGroup, AutoDoneFilterMatch,
    AutoDoneFilterOp, AutoDoneFilterRepository, AutoDoneFilterStatus, AutoDoneFilterType,
    AutoDoneOverlapKind,
};

/// Whether every thread that `b` matches also matches `a`, so `b` does nothing beside `a`. Both
/// are in canonical form.
pub fn covers(a: &AutoDoneFilterConditions, b: &AutoDoneFilterConditions) -> bool {
    let (a, b) = (Scope::new(a), Scope::new(b));
    covers_types(&a, &b)
        && covers_statuses(&a, &b)
        && covers_authors(&a, &b)
        && covers_labels(&a, &b)
        && covers_repositories(&a, &b)
}

/// What to warn about when `draft` would sit beside `other`, a rule that doesn't cover it.
pub fn warning(
    draft: &AutoDoneFilterConditions,
    other: &AutoDoneFilterConditions,
) -> Option<AutoDoneOverlapKind> {
    if covers(draft, other) {
        return Some(AutoDoneOverlapKind::Covers);
    }
    let (a, b) = (Scope::new(draft), Scope::new(other));
    if !overlaps_apart_from_status(&a, &b) {
        return None;
    }
    if a.splits_responses_with(&b) || b.splits_responses_with(&a) {
        return Some(AutoDoneOverlapKind::HidesResponses);
    }
    // Shared threads surprise the user only when one rule excludes threads that the other can match.
    if !overlaps_statuses(&a, &b) {
        None
    } else if b.matches_excluded_by(&a) {
        Some(AutoDoneOverlapKind::DraftExclusionIgnored)
    } else if a.matches_excluded_by(&b) {
        Some(AutoDoneOverlapKind::OtherExclusionIgnored)
    } else {
        None
    }
}

/// A rule's conditions by field.
struct Scope<'a> {
    types: Vec<AutoDoneFilterType>,
    /// `None` matches every status.
    statuses: Option<&'a [AutoDoneFilterStatus]>,
    authors: &'a [AutoDoneFilterAuthorValue],
    excluded_authors: &'a [AutoDoneFilterAuthorName],
    /// The labels of each "is any of" condition. A thread needs one from every condition.
    labels: Vec<&'a [String]>,
    excluded_labels: Vec<&'a String>,
    /// `None` matches every repository.
    repositories: Option<(AutoDoneFilterOp, &'a [AutoDoneFilterRepository])>,
}

impl<'a> Scope<'a> {
    fn new(rule: &'a AutoDoneFilterConditions) -> Self {
        let mut scope = Self {
            types: Vec::new(),
            statuses: None,
            authors: &[],
            excluded_authors: &[],
            labels: Vec::new(),
            excluded_labels: Vec::new(),
            repositories: None,
        };
        match rule.matching {
            AutoDoneFilterMatch::All => {}
        }
        for condition in &rule.conditions {
            match condition {
                AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::Any { values }) => {
                    scope.authors = values;
                }
                AutoDoneFilterCondition::Author(AutoDoneFilterAuthor::None { values }) => {
                    scope.excluded_authors = values;
                }
                AutoDoneFilterCondition::Label { op, values } => match op {
                    AutoDoneFilterOp::Any => scope.labels.push(values),
                    AutoDoneFilterOp::None => scope.excluded_labels.extend(values),
                },
                AutoDoneFilterCondition::Repository { op, values } => {
                    scope.repositories = Some((*op, values));
                }
                AutoDoneFilterCondition::Type { values, .. } => scope.types.clone_from(values),
                AutoDoneFilterCondition::Status { values, .. } => scope.statuses = Some(values),
            }
        }
        // An issue is never merged.
        if scope.statuses == Some(&[AutoDoneFilterStatus::Merged]) {
            scope
                .types
                .retain(|kind| *kind == AutoDoneFilterType::PullRequest);
        }
        scope
    }

    /// Whether the rule names the author, or the group they are in, among those it includes.
    fn names_author(&self, author: &AutoDoneFilterAuthorValue) -> bool {
        let group = match author {
            AutoDoneFilterAuthorValue::Group(group) => *group,
            AutoDoneFilterAuthorValue::Person(_) => AutoDoneFilterGroup::People,
            AutoDoneFilterAuthorValue::Bot(_) => AutoDoneFilterGroup::Bots,
        };
        self.authors.contains(author)
            || self
                .authors
                .contains(&AutoDoneFilterAuthorValue::Group(group))
    }

    fn excludes_author(&self, author: &AutoDoneFilterAuthorValue) -> bool {
        self.excluded_authors
            .iter()
            .any(|excluded| as_value(excluded) == *author)
    }

    fn matches_author(&self, author: &AutoDoneFilterAuthorValue) -> bool {
        self.names_author(author) && !self.excludes_author(author)
    }

    /// Whether this rule can match something that `other`, a rule it overlaps, excludes.
    fn matches_excluded_by(&self, other: &Self) -> bool {
        let label = other
            .excluded_labels
            .iter()
            .any(|label| !self.excluded_labels.contains(label));
        let author = other
            .excluded_authors
            .iter()
            .any(|excluded| self.matches_author(&as_value(excluded)));
        let repository = match other.repositories {
            Some((AutoDoneFilterOp::None, excluded)) => match self.repositories {
                None => true,
                Some((AutoDoneFilterOp::Any, included)) => shares(included, excluded),
                Some((AutoDoneFilterOp::None, also)) => excluded
                    .iter()
                    .any(|repository| !is_listed(repository, also)),
            },
            _ => false,
        };
        label || author || repository
    }

    /// Whether this rule hides threads until someone responds, and `other` hides them from then on.
    fn splits_responses_with(&self, other: &Self) -> bool {
        let has = |scope: &Self, status| scope.statuses.is_some_and(|all| all.contains(&status));
        has(self, AutoDoneFilterStatus::New)
            && !has(self, AutoDoneFilterStatus::Open)
            && has(other, AutoDoneFilterStatus::Open)
            && !has(other, AutoDoneFilterStatus::New)
    }
}

fn as_value(name: &AutoDoneFilterAuthorName) -> AutoDoneFilterAuthorValue {
    match name {
        AutoDoneFilterAuthorName::Person(login) => AutoDoneFilterAuthorValue::Person(login.clone()),
        AutoDoneFilterAuthorName::Bot(login) => AutoDoneFilterAuthorValue::Bot(login.clone()),
    }
}

fn covers_types(a: &Scope, b: &Scope) -> bool {
    b.types.iter().all(|kind| a.types.contains(kind))
}

fn covers_statuses(a: &Scope, b: &Scope) -> bool {
    let Some(allowed) = a.statuses else {
        return true;
    };
    b.statuses
        .unwrap_or(&AutoDoneFilterStatus::ALL)
        .iter()
        .all(|status| allowed.contains(status))
}

fn covers_authors(a: &Scope, b: &Scope) -> bool {
    let includes_all = b
        .authors
        .iter()
        .filter(|author| !b.excludes_author(author))
        .all(|author| a.names_author(author));
    let excludes_none = a
        .excluded_authors
        .iter()
        .all(|excluded| !b.matches_author(&as_value(excluded)));
    includes_all && excludes_none
}

fn covers_labels(a: &Scope, b: &Scope) -> bool {
    let includes_all = a.labels.iter().all(|allowed| {
        b.labels
            .iter()
            .any(|labels| labels.iter().all(|label| allowed.contains(label)))
    });
    let excludes_none = a
        .excluded_labels
        .iter()
        .all(|label| b.excluded_labels.contains(label));
    includes_all && excludes_none
}

fn covers_repositories(a: &Scope, b: &Scope) -> bool {
    match (a.repositories, b.repositories) {
        (None, _) => true,
        (Some((AutoDoneFilterOp::Any, a)), Some((AutoDoneFilterOp::Any, b))) => {
            b.iter().all(|repository| is_listed(repository, a))
        }
        (Some((AutoDoneFilterOp::None, a)), Some((AutoDoneFilterOp::None, b))) => {
            a.iter().all(|excluded| is_listed(excluded, b))
        }
        (Some((AutoDoneFilterOp::None, a)), Some((AutoDoneFilterOp::Any, b))) => !shares(a, b),
        (Some(_), _) => false,
    }
}

fn overlaps_apart_from_status(a: &Scope, b: &Scope) -> bool {
    a.types.iter().any(|kind| b.types.contains(kind))
        && a.authors
            .iter()
            .chain(b.authors)
            .any(|author| a.matches_author(author) && b.matches_author(author))
        && overlaps_labels(a, b)
        && overlaps_repositories(a, b)
}

fn overlaps_statuses(a: &Scope, b: &Scope) -> bool {
    match (a.statuses, b.statuses) {
        (Some(a), Some(b)) => a.iter().any(|status| b.contains(status)),
        _ => true,
    }
}

/// A thread can carry any mix of labels, so strictly, rules for two different labels overlap. They
/// don't count here, because the warning would then show on nearly every rule with a label.
fn overlaps_labels(a: &Scope, b: &Scope) -> bool {
    let ruled_out = |scope: &Scope, other: &Scope| {
        scope.labels.iter().any(|labels| {
            labels
                .iter()
                .all(|label| other.excluded_labels.contains(&label))
        })
    };
    if ruled_out(a, b) || ruled_out(b, a) {
        return false;
    }
    a.labels.is_empty()
        || b.labels.is_empty()
        || a.labels
            .iter()
            .flat_map(|labels| labels.iter())
            .any(|label| b.labels.iter().any(|labels| labels.contains(label)))
}

fn overlaps_repositories(a: &Scope, b: &Scope) -> bool {
    match (a.repositories, b.repositories) {
        (Some((AutoDoneFilterOp::Any, a)), Some((AutoDoneFilterOp::Any, b))) => shares(a, b),
        (Some((AutoDoneFilterOp::Any, included)), Some((AutoDoneFilterOp::None, excluded)))
        | (Some((AutoDoneFilterOp::None, excluded)), Some((AutoDoneFilterOp::Any, included))) => {
            included
                .iter()
                .any(|repository| !is_listed(repository, excluded))
        }
        _ => true,
    }
}

/// Whether two lists have a repository in common.
fn shares(a: &[AutoDoneFilterRepository], b: &[AutoDoneFilterRepository]) -> bool {
    a.iter().any(|repository| is_listed(repository, b))
        || b.iter().any(|repository| is_listed(repository, a))
}

/// Whether a list holds a repository, by name or by its owner. An owner is listed only as an owner.
fn is_listed(repository: &AutoDoneFilterRepository, list: &[AutoDoneFilterRepository]) -> bool {
    list.contains(repository)
        || match repository {
            AutoDoneFilterRepository::Repo(name) => list.iter().any(|listed| match listed {
                AutoDoneFilterRepository::Owner(owner) => name
                    .split_once('/')
                    .is_some_and(|(repository_owner, _)| repository_owner == owner),
                AutoDoneFilterRepository::Repo(_) => false,
            }),
            AutoDoneFilterRepository::Owner(_) => false,
        }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    /// A rule for issues and pull requests from other people, with `conditions` added. A type or
    /// an "is any of" author among them replaces that default.
    fn rule(conditions: Value) -> AutoDoneFilterConditions {
        let Value::Array(mut all) = conditions else {
            panic!("conditions are a list");
        };
        for default in [
            json!({"field": "type", "op": "any", "values": ["issue", "pull-request"]}),
            json!({"field": "author", "op": "any", "values": [{"group": "people"}]}),
        ] {
            let is_replaced = all
                .iter()
                .any(|given| given["field"] == default["field"] && given["op"] == default["op"]);
            if !is_replaced {
                all.push(default);
            }
        }
        serde_json::from_value(json!({"match": "all", "conditions": all})).unwrap()
    }

    fn any(field: &str, values: Value) -> Value {
        json!({"field": field, "op": "any", "values": values})
    }

    fn none(field: &str, values: Value) -> Value {
        json!({"field": field, "op": "none", "values": values})
    }

    #[test]
    fn should_cover_a_rule_only_when_every_thread_it_matches_is_matched() {
        let people = || any("author", json!([{"group": "people"}]));
        let everyone = || any("author", json!([{"group": "people"}, {"group": "bots"}]));
        let mona = || json!([{"person": "mona"}]);
        let bot = || json!([{"bot": "mona"}]);
        let web = || json!([{"repo": "acme/web"}]);
        let acme = || json!([{"owner": "acme"}]);
        let closed = || any("status", json!(["closed"]));
        // (case, a, b, whether a covers b)
        let cases = [
            ("equal rules", json!([closed()]), json!([closed()]), true),
            (
                "an exclusion narrows the covered rule",
                json!([any("type", json!(["issue"])), closed()]),
                json!([
                    any("type", json!(["issue"])),
                    closed(),
                    none("label", json!(["bug"]))
                ]),
                true,
            ),
            (
                "an exclusion narrows the covering rule",
                json!([
                    any("type", json!(["issue"])),
                    closed(),
                    none("label", json!(["bug"]))
                ]),
                json!([any("type", json!(["issue"])), closed()]),
                false,
            ),
            // Types.
            (
                "fewer types",
                json!([]),
                json!([any("type", json!(["issue"]))]),
                true,
            ),
            (
                "more types",
                json!([any("type", json!(["issue"]))]),
                json!([]),
                false,
            ),
            (
                "merged means pull requests only",
                json!([any("type", json!(["pull-request"]))]),
                json!([any("status", json!(["merged"]))]),
                true,
            ),
            (
                "merged or closed can be an issue",
                json!([any("type", json!(["pull-request"]))]),
                json!([any("status", json!(["merged", "closed"]))]),
                false,
            ),
            // Statuses.
            ("a status against none", json!([]), json!([closed()]), true),
            (
                "fewer statuses",
                json!([any("status", json!(["draft", "closed"]))]),
                json!([closed()]),
                true,
            ),
            (
                "more statuses",
                json!([closed()]),
                json!([any("status", json!(["draft", "closed"]))]),
                false,
            ),
            (
                "no status against all five",
                json!([any(
                    "status",
                    json!(["new", "open", "draft", "merged", "closed"])
                )]),
                json!([]),
                true,
            ),
            (
                "no status against four",
                json!([any("status", json!(["new", "open", "draft", "closed"]))]),
                json!([]),
                false,
            ),
            // Included authors.
            (
                "a person in the group",
                json!([people()]),
                json!([any("author", mona())]),
                true,
            ),
            (
                "a bot isn't in the people group",
                json!([people()]),
                json!([any("author", bot())]),
                false,
            ),
            (
                "a bot in the group",
                json!([any("author", json!([{"group": "bots"}]))]),
                json!([any("author", bot())]),
                true,
            ),
            (
                "the same person",
                json!([any("author", mona())]),
                json!([any("author", mona())]),
                true,
            ),
            (
                "a group against one person",
                json!([any("author", mona())]),
                json!([people()]),
                false,
            ),
            ("more groups", json!([people()]), json!([everyone()]), false),
            (
                "an author the rule itself excludes",
                json!([people()]),
                json!([
                    any("author", json!([{"group": "people"}, {"bot": "mona"}])),
                    none("author", bot()),
                ]),
                true,
            ),
            // Excluded authors.
            (
                "both exclude the person",
                json!([none("author", mona())]),
                json!([none("author", mona())]),
                true,
            ),
            (
                "only the covering rule excludes",
                json!([none("author", mona())]),
                json!([]),
                false,
            ),
            (
                "the excluded person is named",
                json!([none("author", mona())]),
                json!([any("author", mona())]),
                false,
            ),
            (
                "the excluded bot isn't in the rule",
                json!([everyone(), none("author", bot())]),
                json!([people()]),
                true,
            ),
            // Included labels.
            (
                "fewer labels",
                json!([any("label", json!(["bug", "stale"]))]),
                json!([any("label", json!(["bug"]))]),
                true,
            ),
            (
                "more labels",
                json!([any("label", json!(["bug"]))]),
                json!([any("label", json!(["bug", "stale"]))]),
                false,
            ),
            (
                "no label",
                json!([any("label", json!(["bug"]))]),
                json!([]),
                false,
            ),
            (
                "one of two label conditions is enough",
                json!([any("label", json!(["bug"]))]),
                json!([any("label", json!(["bug"])), any("label", json!(["stale"]))]),
                true,
            ),
            (
                "every label condition must hold",
                json!([any("label", json!(["bug"])), any("label", json!(["stale"]))]),
                json!([any("label", json!(["bug"]))]),
                false,
            ),
            // Excluded labels.
            (
                "the exclusions of two conditions add up",
                json!([none("label", json!(["bug", "stale"]))]),
                json!([
                    none("label", json!(["bug"])),
                    none("label", json!(["stale"]))
                ]),
                true,
            ),
            (
                "one exclusion is missing",
                json!([none("label", json!(["bug", "stale"]))]),
                json!([none("label", json!(["bug"]))]),
                false,
            ),
            // Included repositories.
            (
                "an owner covers its repository",
                json!([any("repository", acme())]),
                json!([any("repository", web())]),
                true,
            ),
            (
                "a repository doesn't cover its owner",
                json!([any("repository", web())]),
                json!([any("repository", acme())]),
                false,
            ),
            (
                "another owner's repository",
                json!([any("repository", acme())]),
                json!([any("repository", json!([{"repo": "acme-labs/web"}]))]),
                false,
            ),
            (
                "any repository",
                json!([any("repository", web())]),
                json!([]),
                false,
            ),
            (
                "an exclusion against an inclusion",
                json!([any("repository", web())]),
                json!([none("repository", web())]),
                false,
            ),
            // Excluded repositories.
            (
                "the owner is excluded",
                json!([none("repository", web())]),
                json!([none("repository", acme())]),
                true,
            ),
            (
                "only one of the owner's repositories is excluded",
                json!([none("repository", acme())]),
                json!([none("repository", web())]),
                false,
            ),
            (
                "another repository is included",
                json!([none("repository", web())]),
                json!([any("repository", json!([{"repo": "acme/api"}]))]),
                true,
            ),
            (
                "the excluded repository's owner is included",
                json!([none("repository", web())]),
                json!([any("repository", acme())]),
                false,
            ),
            (
                "the excluded owner's repository is included",
                json!([none("repository", acme())]),
                json!([any("repository", web())]),
                false,
            ),
            (
                "nothing is excluded",
                json!([none("repository", web())]),
                json!([]),
                false,
            ),
        ];
        for (case, a, b, expected) in cases {
            assert_eq!(covers(&rule(a), &rule(b)), expected, "{case}");
        }
    }

    #[test]
    fn should_warn_by_how_a_draft_and_another_rule_share_threads() {
        use AutoDoneOverlapKind::{Covers, HidesResponses, OtherExclusionIgnored};
        let status = |values: Value| any("status", values);
        let label = |name: &str| any("label", json!([name]));
        let author = |values: Value| any("author", values);
        let repository = |values: Value| any("repository", values);
        // (case, draft, other, warning)
        let cases = [
            (
                "the draft matches more",
                json!([]),
                json!([label("bug")]),
                Some(Covers),
            ),
            (
                "some statuses are shared",
                json!([status(json!(["draft", "closed"]))]),
                json!([status(json!(["merged", "closed"]))]),
                Some(OtherExclusionIgnored),
            ),
            (
                "no status is shared",
                json!([status(json!(["draft"]))]),
                json!([status(json!(["closed"]))]),
                None,
            ),
            (
                "one has no status",
                json!([label("bug")]),
                json!([status(json!(["closed"]))]),
                Some(OtherExclusionIgnored),
            ),
            (
                "no type is shared",
                json!([any("type", json!(["issue"])), label("bug")]),
                json!([any("type", json!(["pull-request"]))]),
                None,
            ),
            (
                "merged pull requests against issues",
                json!([any("type", json!(["issue"])), label("bug")]),
                json!([status(json!(["merged"]))]),
                None,
            ),
            // Authors.
            (
                "a person against bots",
                json!([author(json!([{"person": "mona"}]))]),
                json!([author(json!([{"group": "bots"}])), label("bug")]),
                None,
            ),
            (
                "a named person against their group",
                json!([author(json!([{"person": "mona"}]))]),
                json!([label("bug")]),
                Some(OtherExclusionIgnored),
            ),
            (
                "the only shared person is excluded",
                json!([author(json!([{"person": "mona"}]))]),
                json!([none("author", json!([{"person": "mona"}]))]),
                None,
            ),
            // Repositories.
            (
                "an owner against its repository",
                json!([repository(json!([{"repo": "acme/web"}]))]),
                json!([repository(json!([{"owner": "acme"}])), label("bug")]),
                Some(OtherExclusionIgnored),
            ),
            (
                "different repositories",
                json!([repository(json!([{"repo": "acme/web"}]))]),
                json!([repository(json!([{"repo": "acme/api"}]))]),
                None,
            ),
            (
                "the only repository is excluded",
                json!([repository(json!([{"repo": "acme/web"}]))]),
                json!([none("repository", json!([{"owner": "acme"}]))]),
                None,
            ),
            (
                "one of an owner's repositories is excluded",
                json!([repository(json!([{"owner": "acme"}]))]),
                json!([none("repository", json!([{"repo": "acme/web"}]))]),
                Some(OtherExclusionIgnored),
            ),
            // Labels.
            (
                "different labels",
                json!([label("stale")]),
                json!([label("wontfix")]),
                None,
            ),
            (
                "a shared label",
                json!([any("label", json!(["bug", "stale"]))]),
                json!([any("label", json!(["bug", "wontfix"]))]),
                Some(OtherExclusionIgnored),
            ),
            (
                "every label is excluded",
                json!([label("bug")]),
                json!([none("label", json!(["bug"]))]),
                None,
            ),
            (
                "one label is excluded",
                json!([any("label", json!(["bug", "stale"]))]),
                json!([none("label", json!(["bug"]))]),
                Some(OtherExclusionIgnored),
            ),
            // Responses.
            (
                "newly opened beside opened with responses",
                json!([status(json!(["new"]))]),
                json!([status(json!(["open"]))]),
                Some(HidesResponses),
            ),
            (
                "opened with responses beside newly opened, with a shared status",
                json!([status(json!(["open", "closed"]))]),
                json!([status(json!(["new", "closed"]))]),
                Some(HidesResponses),
            ),
            (
                "responses to different authors' threads",
                json!([status(json!(["new"]))]),
                json!([author(json!([{"group": "bots"}])), status(json!(["open"]))]),
                None,
            ),
            (
                "one rule already hides responses",
                json!([status(json!(["new", "open"])), label("bug")]),
                json!([status(json!(["open"]))]),
                Some(OtherExclusionIgnored),
            ),
        ];
        for (case, draft, mut other, expected) in cases {
            // An exclusion that the draft ignores, because shared threads need no warning without one.
            let ignored = none("label", json!(["unrelated"]));
            other.as_array_mut().unwrap().push(ignored);
            assert_eq!(warning(&rule(draft), &rule(other)), expected, "{case}");
        }
    }

    #[test]
    fn should_warn_only_about_exclusions_that_the_other_rule_ignores() {
        let everyone = || any("author", json!([{"group": "people"}, {"group": "bots"}]));
        let not_bug = || none("label", json!(["bug"]));
        let not_mona = || none("author", json!([{"person": "mona"}]));
        let not_web = || none("repository", json!([{"repo": "acme/web"}]));
        let not_acme = || none("repository", json!([{"owner": "acme"}]));
        let from = |owner: &str| any("repository", json!([{"owner": owner}]));
        // (case, one rule's conditions, the other's, whether the other ignores an exclusion of the first)
        let cases = [
            ("no exclusion", vec![], vec![], false),
            ("a label", vec![not_bug()], vec![], true),
            ("the same label", vec![not_bug()], vec![not_bug()], false),
            ("a person", vec![not_mona()], vec![], true),
            ("the same person", vec![not_mona()], vec![not_mona()], false),
            (
                "a bot that the other rule doesn't include",
                vec![everyone(), none("author", json!([{"bot": "mona"}]))],
                vec![],
                false,
            ),
            ("a repository", vec![not_web()], vec![], true),
            ("its owner", vec![not_web()], vec![from("acme")], true),
            (
                "another owner",
                vec![not_web()],
                vec![from("widgets")],
                false,
            ),
            (
                "the same repository",
                vec![not_web()],
                vec![not_web()],
                false,
            ),
        ];
        for (case, mut excluding, mut other, is_ignored) in cases {
            // Neither rule covers the other.
            excluding.push(any("status", json!(["closed"])));
            other.push(any("label", json!(["stale"])));
            let (excluding, other) = (rule(json!(excluding)), rule(json!(other)));
            let expected = |kind| is_ignored.then_some(kind);
            assert_eq!(
                warning(&excluding, &other),
                expected(AutoDoneOverlapKind::DraftExclusionIgnored),
                "{case}, in the draft"
            );
            assert_eq!(
                warning(&other, &excluding),
                expected(AutoDoneOverlapKind::OtherExclusionIgnored),
                "{case}, in the other rule"
            );
        }

        // Excluding one repository ignores the exclusion of its owner's others, but not the reverse.
        let wider = rule(json!([any("status", json!(["closed"])), not_acme()]));
        let narrower = rule(json!([any("label", json!(["stale"])), not_web()]));
        assert_eq!(
            warning(&wider, &narrower),
            Some(AutoDoneOverlapKind::DraftExclusionIgnored)
        );
        assert_eq!(
            warning(&narrower, &wider),
            Some(AutoDoneOverlapKind::OtherExclusionIgnored)
        );
    }
}
