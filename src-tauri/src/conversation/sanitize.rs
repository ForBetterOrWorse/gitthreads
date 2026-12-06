//! The ammonia policy for HTML that GitHub renders (`bodyHTML`). Every body passes through
//! `sanitize_html` before it is cached or returned to the webview.

use std::borrow::Cow;
use std::sync::LazyLock;

use ammonia::{Builder, UrlRelative};

static POLICY: LazyLock<Builder<'static>> = LazyLock::new(|| {
    let mut builder = Builder::default();
    builder
        .add_tags(["details", "summary", "g-emoji", "input"])
        .add_tag_attributes("g-emoji", ["alias"])
        .add_tag_attributes("input", ["disabled", "checked"])
        // `type` is allowed only through the value rule below, so only "checkbox" passes.
        .add_tag_attribute_values("input", "type", ["checkbox"])
        .add_generic_attributes(["class"])
        // A long thread can hold many images; the webview loads each one only when it scrolls near.
        .set_tag_attribute_value("img", "loading", "lazy")
        .url_schemes(["http", "https", "mailto"].into_iter().collect())
        .url_relative(UrlRelative::Deny)
        .link_rel(Some("noopener noreferrer"))
        .attribute_filter(|element, attribute, value| match (element, attribute) {
            ("img", "src") if !is_https(value) => None,
            _ => Some(Cow::Borrowed(value)),
        });
    builder
});

fn is_https(value: &str) -> bool {
    value
        .trim_start()
        .get(..8)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("https://"))
}

pub fn sanitize_html(html: &str) -> String {
    POLICY.clean(html).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_apply_the_policy_to_each_case() {
        // (input, substrings that must appear, substrings that must not)
        let cases: &[(&str, &[&str], &[&str])] = &[
            (
                "<p>hi</p><script>alert(1)</script>",
                &["<p>hi</p>"],
                &["script", "alert"],
            ),
            (
                "<p onclick=\"x()\" onmouseover=\"y()\">hi</p>",
                &["<p>hi</p>"],
                &["onclick", "onmouseover"],
            ),
            (
                "<a href=\"javascript:alert(1)\">x</a>",
                &[">x</a>"],
                &["javascript"],
            ),
            ("<p style=\"color:red\">x</p>", &["<p>x</p>"], &["style"]),
            (
                "<iframe src=\"https://e.com\"></iframe><form><button>b</button></form><object data=\"x\"></object>",
                &[],
                &["iframe", "<form", "object"],
            ),
            (
                "<div class=\"highlight highlight-source-js\"><pre class=\"notranslate\">x</pre></div>",
                &[
                    "class=\"highlight highlight-source-js\"",
                    "class=\"notranslate\"",
                ],
                &[],
            ),
            (
                "<ul class=\"contains-task-list\"><li class=\"task-list-item\"><input type=\"checkbox\" class=\"task-list-item-checkbox\" disabled checked> done</li></ul>",
                &[
                    "<input",
                    "type=\"checkbox\"",
                    "disabled",
                    "checked",
                    "task-list-item-checkbox",
                ],
                &[],
            ),
            (
                "<input type=\"text\" value=\"x\">",
                &[],
                &["type=\"text\"", "value"],
            ),
            (
                "<details><summary>More</summary>body</details>",
                &["<details><summary>More</summary>body</details>"],
                &[],
            ),
            (
                "<g-emoji class=\"g-emoji\" alias=\"tada\" fallback-src=\"https://x/y.png\">x</g-emoji>",
                &["<g-emoji", "alias=\"tada\"", "class=\"g-emoji\""],
                &["fallback-src"],
            ),
            (
                "<img src=\"http://example.com/a.png\" alt=\"a\">",
                &["alt=\"a\""],
                &["http://"],
            ),
            (
                "<img src=\"https://camo.githubusercontent.com/a.png\" alt=\"a\">",
                &["src=\"https://camo.githubusercontent.com/a.png\""],
                &[],
            ),
            (
                "<img src=\"https://camo.githubusercontent.com/a.png\" alt=\"a\"><img src=\"https://camo.githubusercontent.com/b.png\" loading=\"eager\">",
                &["alt=\"a\" loading=\"lazy\"", "b.png\" loading=\"lazy\""],
                &["eager"],
            ),
            (
                "<a href=\"https://github.com/o/r\">r</a><a href=\"mailto:a@b.c\">m</a><a href=\"http://e.com\">h</a>",
                &[
                    "<a href=\"https://github.com/o/r\" rel=\"noopener noreferrer\">r</a>",
                    "href=\"mailto:a@b.c\"",
                    "href=\"http://e.com\"",
                    "rel=\"noopener noreferrer\"",
                ],
                &[],
            ),
        ];
        for (input, present, absent) in cases {
            let output = sanitize_html(input);
            for needle in *present {
                assert!(
                    output.contains(needle),
                    "{input} -> {output} lacks {needle}"
                );
            }
            for needle in *absent {
                assert!(!output.contains(needle), "{input} -> {output} has {needle}");
            }
        }
    }
}
