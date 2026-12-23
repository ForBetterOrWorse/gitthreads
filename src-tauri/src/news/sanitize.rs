//! The ammonia policy for news post bodies. Posts get their own policy, separate from
//! conversation bodies, because they embed videos and because their media may load only from a
//! fixed list of hosts: an image or video from any other host loses its URL. The webview's CSP
//! must allow the same hosts, or the media this policy keeps will not load.

use std::borrow::Cow;
use std::sync::LazyLock;

use ammonia::{Builder, UrlRelative};
use url::Url;

use crate::dto::SanitizedHtml;

/// Origins an `img` may load from. Mirrors the https `img-src` sources in the webview CSP. An
/// entry of the form `https://*.<domain>` matches any subdomain of `<domain>`, not the domain
/// itself.
pub const IMAGE_ORIGINS: &[&str] = &[
    "https://blog.github.com",
    "https://*.githubusercontent.com",
    "https://github.githubassets.com",
    "https://github.com",
];

/// The only origin a `video` may load its `src` or `poster` from.
pub const VIDEO_ORIGIN: &str = "https://blog.github.com";

const SUBDOMAIN_WILDCARD_PREFIX: &str = "https://*.";

static POLICY: LazyLock<Builder<'static>> = LazyLock::new(|| {
    let mut builder = Builder::default();
    builder
        .add_tags(["video"])
        .add_tag_attributes(
            "video",
            [
                "src",
                "poster",
                "controls",
                "muted",
                "loop",
                "playsinline",
                "preload",
                "width",
                "height",
                "aria-label",
            ],
        )
        // Viewers start playback themselves, and only metadata loads until they do.
        // The blog's video embeds are a link with a thumbnail. The thumbnail is dropped, and
        // the UI turns the link into a play button.
        .add_tag_attributes("a", ["aria-label", "data-video-play"])
        .set_tag_attribute_value("video", "controls", "")
        .set_tag_attribute_value("video", "preload", "metadata")
        .set_tag_attribute_value("img", "loading", "lazy")
        .url_schemes(["http", "https", "mailto"].into_iter().collect())
        .url_relative(UrlRelative::Deny)
        .link_rel(Some("noopener noreferrer"))
        .attribute_filter(|element, attribute, value| {
            let allowed = match (element, attribute) {
                ("img", "src") => is_allowed_image_url(value),
                ("video", "src" | "poster") => is_allowed_video_url(value),
                _ => true,
            };
            allowed.then_some(Cow::Borrowed(value))
        });
    builder
});

pub fn sanitize_post_html(html: &str) -> SanitizedHtml {
    SanitizedHtml::clean(&POLICY, html)
}

fn is_allowed_image_url(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| {
        IMAGE_ORIGINS
            .iter()
            .any(|pattern| origin_matches(pattern, &url))
    })
}

fn is_allowed_video_url(value: &str) -> bool {
    Url::parse(value).is_ok_and(|url| origin_matches(VIDEO_ORIGIN, &url))
}

fn origin_matches(pattern: &str, url: &Url) -> bool {
    match pattern.strip_prefix(SUBDOMAIN_WILDCARD_PREFIX) {
        Some(domain) => {
            url.scheme() == "https"
                && url.port().is_none()
                && url
                    .host_str()
                    .is_some_and(|host| is_subdomain_of(host, domain))
        }
        None => url.origin().ascii_serialization() == pattern,
    }
}

fn is_subdomain_of(host: &str, domain: &str) -> bool {
    host.strip_suffix(domain)
        .and_then(|label| label.strip_suffix('.'))
        .is_some_and(|label| !label.is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn should_apply_the_post_policy_to_each_case() {
        // (input, substrings that must appear, substrings that must not)
        let cases: &[(&str, &[&str], &[&str])] = &[
            (
                "<p>hi</p><script>alert(1)</script>",
                &["<p>hi</p>"],
                &["script", "alert"],
            ),
            (
                "<p class=\"x\" style=\"color:red\" onclick=\"y()\">hi</p>",
                &["<p>hi</p>"],
                &["class", "style", "onclick"],
            ),
            (
                "<img src=\"https://evil.example/a.png\" alt=\"a\">",
                &["alt=\"a\""],
                &["src=", "evil.example"],
            ),
            (
                "<img src=\"https://blog.github.com/media/a.png\" alt=\"a\">",
                &[
                    "src=\"https://blog.github.com/media/a.png\"",
                    "loading=\"lazy\"",
                ],
                &[],
            ),
            (
                "<img src=\"https://user-images.githubusercontent.com/a.png\">",
                &["src=\"https://user-images.githubusercontent.com/a.png\""],
                &[],
            ),
            (
                "<img src=\"https://githubusercontent.com/a.png\">",
                &["<img"],
                &["src="],
            ),
            (
                "<img src=\"https://blog.github.com.evil.example/a.png\">",
                &["<img"],
                &["src=", "evil.example"],
            ),
            (
                "<img src=\"https://evilgithubusercontent.com/a.png\">",
                &["<img"],
                &["src=", "evil"],
            ),
            (
                "<img src=\"http://blog.github.com/a.png\">",
                &["<img"],
                &["src="],
            ),
            (
                "<video src=\"https://blog.github.com/media/a.mp4\" poster=\"https://blog.github.com/media/a.png\" autoplay data-autoplay=\"true\" muted loop playsinline width=\"640\" height=\"360\" aria-label=\"Demo\" class=\"wp-video\" onplay=\"x()\"></video>",
                &[
                    "src=\"https://blog.github.com/media/a.mp4\"",
                    "poster=\"https://blog.github.com/media/a.png\"",
                    "muted",
                    "loop",
                    "playsinline",
                    "width=\"640\"",
                    "height=\"360\"",
                    "aria-label=\"Demo\"",
                    "controls=\"\"",
                    "preload=\"metadata\"",
                ],
                &["autoplay", "class", "onplay"],
            ),
            (
                "<video src=\"https://evil.example/a.mp4\" poster=\"https://evil.example/a.png\" preload=\"auto\"></video>",
                &["<video", "controls=\"\"", "preload=\"metadata\""],
                &["src=", "poster=", "evil.example", "auto\""],
            ),
            (
                "<video src=\"https://blog.github.com.evil.example/a.mp4\" poster=\"https://github.com/a.png\"></video>",
                &["<video"],
                &["src=", "poster="],
            ),
            (
                "<video controls><source src=\"https://blog.github.com/media/a.mp4\" type=\"video/mp4\"><track src=\"https://blog.github.com/a.vtt\"></video>",
                &["<video"],
                &["<source", "<track", "a.mp4", "a.vtt"],
            ),
            (
                "<iframe src=\"https://blog.github.com/x\"></iframe><form><button>b</button></form><object data=\"x\"></object>",
                &[],
                &["iframe", "<form", "object"],
            ),
            (
                "<div data-embed-url=\"https://www.youtube-nocookie.com/embed/abc\" data-title=\"Demo\"><a href=\"https://www.youtube.com/watch?v=abc\" aria-label=\"Play video: Demo\" data-video-play=\"\"><img src=\"https://i.ytimg.com/vi/abc/hqdefault.jpg\" alt=\"Demo\"></a></div>",
                &[
                    "href=\"https://www.youtube.com/watch?v=abc\"",
                    "aria-label=\"Play video: Demo\"",
                    "data-video-play=\"\"",
                ],
                &["src=", "ytimg", "data-embed-url", "data-title"],
            ),
            (
                "<a href=\"https://docs.github.com/x\">d</a><a href=\"javascript:alert(1)\">j</a><a href=\"/rel\">r</a>",
                &["<a href=\"https://docs.github.com/x\" rel=\"noopener noreferrer\">d</a>"],
                &["javascript", "/rel"],
            ),
        ];
        for (input, present, absent) in cases {
            let sanitized = sanitize_post_html(input);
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
