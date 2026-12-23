//! The ammonia policy for HTML that GitHub renders (`bodyHTML`). Every body passes through
//! `sanitize_html` before it is cached or returned to the webview.

use std::borrow::Cow;
use std::sync::LazyLock;

use ammonia::{Builder, UrlRelative};
use regex::{Captures, Regex};
use url::Url;

use crate::dto::SanitizedHtml;

/// GitHub signs each uploaded image and video for this host, and the address expires within minutes.
const SIGNED_UPLOAD_HOST: &str = "private-user-images.githubusercontent.com";

/// The file name of a signed upload, `<digits>-<uuid>.<type>`.
static SIGNED_UPLOAD_FILE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^[0-9]+-([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\.[0-9A-Za-z]+$",
    )
    .expect("the pattern is valid")
});

/// A whole `video` element. `\s` before `src` keeps `data-canonical-src` from matching.
static VIDEO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?s)<video\b[^>]*?\ssrc="([^"]*)"[^>]*>.*?</video>"#)
        .expect("the pattern is valid")
});

static POLICY: LazyLock<Builder<'static>> = LazyLock::new(|| {
    let mut builder = Builder::default();
    builder
        .add_tags(["details", "summary", "g-emoji", "input"])
        .add_tag_attributes("g-emoji", ["alias"])
        .add_tag_attributes("input", ["disabled", "checked"])
        // `type` is allowed only through the value rule below, so only "checkbox" passes.
        .add_tag_attribute_values("input", "type", ["checkbox"])
        .add_generic_attributes(["class"])
        // GitHub opens the block around a video, and a closed one would hide the video's link.
        .add_tag_attributes("details", ["open"])
        // A long thread can hold many images; the webview loads each one only when it scrolls near.
        .set_tag_attribute_value("img", "loading", "lazy")
        .url_schemes(["http", "https", "mailto"].into_iter().collect())
        .url_relative(UrlRelative::Deny)
        .link_rel(Some("noopener noreferrer"))
        .attribute_filter(|element, attribute, value| match (element, attribute) {
            ("img", "src") if !is_https(value) => None,
            // Only links get the permanent address. An image keeps its signed `src`, because the
            // permanent address redirects to a host the content security policy blocks.
            ("a", "href") => {
                Some(permanent_upload_url(value).map_or(Cow::Borrowed(value), Cow::Owned))
            }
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

/// The address of a signed upload that keeps working, built from the upload's uuid alone.
fn permanent_upload_url(address: &str) -> Option<String> {
    let url = Url::parse(address).ok()?;
    if url.scheme() != "https" || url.host_str() != Some(SIGNED_UPLOAD_HOST) {
        return None;
    }
    let file = url.path_segments()?.next_back()?;
    let uuid = &SIGNED_UPLOAD_FILE.captures(file)?[1];
    Some(format!("https://github.com/user-attachments/assets/{uuid}"))
}

/// The policy drops `video`, so an uploaded one becomes a link before cleaning.
fn link_uploaded_videos(html: &str) -> Cow<'_, str> {
    VIDEO.replace_all(html, |video: &Captures| {
        match permanent_upload_url(&video[1]) {
            Some(url) => format!("<a href=\"{url}\">Watch the video on GitHub</a>"),
            None => video[0].to_string(),
        }
    })
}

pub fn sanitize_html(html: &str) -> SanitizedHtml {
    SanitizedHtml::clean(&POLICY, &link_uploaded_videos(html))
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
            // A linked upload: the link gets the permanent address, the image keeps the signed one.
            (
                "<a target=\"_blank\" rel=\"noopener noreferrer\" href=\"https://private-user-images.githubusercontent.com/1001/2002-0a1b2c3d-1111-2222-3333-444455556666.png?jwt=aaa.bbb.ccc\"><img width=\"838\" height=\"1273\" alt=\"image\" src=\"https://private-user-images.githubusercontent.com/1001/2002-0a1b2c3d-1111-2222-3333-444455556666.png?jwt=aaa.bbb.ccc\" style=\"max-width: 100%\" class=\"js-gh-image-fallback\"></a>",
                &[
                    "href=\"https://github.com/user-attachments/assets/0a1b2c3d-1111-2222-3333-444455556666\"",
                    "src=\"https://private-user-images.githubusercontent.com/1001/2002-0a1b2c3d-1111-2222-3333-444455556666.png?jwt=aaa.bbb.ccc\"",
                ],
                &["href=\"https://private-user-images"],
            ),
            (
                "<details open=\"\" class=\"details-reset border rounded-2\">\n  <summary class=\"tmp-px-3 py-2\">\n    <svg aria-hidden=\"true\" class=\"octicon octicon-device-camera-video\"><path d=\"M16 3.75v8.5\"></path></svg>\n    <span class=\"m-1\">demo.mp4</span>\n    <span class=\"dropdown-caret\"></span>\n  </summary>\n\n  <video src=\"https://private-user-images.githubusercontent.com/1001/3003-9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff.mp4?jwt=ddd.eee.fff&amp;x=1\" data-canonical-src=\"https://private-user-images.githubusercontent.com/1001/3003-9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff.mp4?jwt=ddd.eee.fff&amp;x=1\" controls=\"controls\" muted=\"muted\" class=\"d-block rounded-bottom-2 border-top width-fit\" style=\"max-height:640px; min-height: 200px\">\n\n  </video>\n</details>",
                &[
                    "<details open",
                    "href=\"https://github.com/user-attachments/assets/9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff\"",
                    ">Watch the video on GitHub</a>",
                ],
                &["jwt", "<video"],
            ),
            (
                "<video src=\"https://evil.example/1001/3003-9f8e7d6c-aaaa-bbbb-cccc-ddddeeeeffff.mp4?jwt=ddd.eee.fff\"></video>",
                &[],
                &["<video", "<a", "Watch the video", "evil.example"],
            ),
            (
                "<a href=\"https://private-user-images.githubusercontent.com.evil.example/1001/2002-0a1b2c3d-1111-2222-3333-444455556666.png?jwt=aaa.bbb.ccc\">x</a>",
                &[
                    "href=\"https://private-user-images.githubusercontent.com.evil.example/1001/2002-0a1b2c3d-1111-2222-3333-444455556666.png?jwt=aaa.bbb.ccc\"",
                ],
                &["user-attachments"],
            ),
        ];
        for (input, present, absent) in cases {
            let sanitized = sanitize_html(input);
            let output = sanitized.as_str();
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
