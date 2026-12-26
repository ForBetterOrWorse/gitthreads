//! Turns a GitHub RSS feed (changelog or blog) into posts. The feed is untrusted input: an item that fails any
//! rule below is skipped, and the rest of the feed is kept. A feed whose items all fail is an error,
//! so a format change doesn't pass for a feed with no news.

use jiff::Timestamp;
use jiff::fmt::rfc2822;
use rss::{Category, Channel, Item};
use url::Url;

use super::sanitize::sanitize_post_html;
use super::{FeedPost, Source};

const MAX_GUID_BYTES: usize = 512;
const POST_HOSTS: &[&str] = &["blog.github.com", "github.blog"];
const TYPE_DOMAIN: &str = "changelog-type";
const LABEL_DOMAIN: &str = "changelog-label";
const FOOTER_START: &str = "<p>The post ";
const FOOTER_MARKER: &str = " appeared first on ";

#[derive(Debug, thiserror::Error)]
pub enum ParseError {
    #[error("news feed is not valid RSS: {0}")]
    Feed(#[from] rss::Error),
    #[error("no item in the news feed is valid")]
    NoValidItem,
}

pub fn parse_feed(source: Source, xml: &str) -> Result<Vec<FeedPost>, ParseError> {
    let channel = Channel::read_from(xml.as_bytes())?;
    let posts: Vec<FeedPost> = channel
        .items()
        .iter()
        .filter_map(|item| parse_item(source, item))
        .collect();
    if posts.is_empty() && !channel.items().is_empty() {
        return Err(ParseError::NoValidItem);
    }
    Ok(posts)
}

fn parse_item(source: Source, item: &Item) -> Option<FeedPost> {
    let guid = parse_guid(item)?;
    let title = item.title().map(str::trim).filter(|t| !t.is_empty())?;
    let url = item.link().filter(|link| is_post_url(link))?;
    let published_at = parse_date(item.pub_date()?)?;
    let body = item.content().or(item.description()).unwrap_or_default();
    let (kind, labels) = match source {
        Source::Changelog => (
            parse_kind(item.categories()),
            parse_labels(item.categories()),
        ),
        Source::Blog => (Some(parse_section(item.categories())?), Vec::new()),
    };
    Some(FeedPost {
        source,
        guid: guid.to_owned(),
        title: title.to_owned(),
        url: url.to_owned(),
        published_at,
        kind,
        labels,
        body_html: sanitize_post_html(strip_footer(body)),
    })
}

fn parse_guid(item: &Item) -> Option<&str> {
    item.guid()
        .map(|guid| guid.value().trim())
        .filter(|guid| !guid.is_empty() && guid.len() <= MAX_GUID_BYTES)
}

/// Whether the link is a page on one of GitHub's blog hosts.
pub fn is_post_url(link: &str) -> bool {
    Url::parse(link).is_ok_and(|url| {
        url.scheme() == "https"
            && url
                .host_str()
                .is_some_and(|host| POST_HOSTS.contains(&host))
    })
}

fn parse_date(value: &str) -> Option<Timestamp> {
    rfc2822::DateTimeParser::new()
        .parse_timestamp(value.trim())
        .ok()
}

fn category_names<'a>(
    categories: &'a [Category],
    domain: &'a str,
) -> impl Iterator<Item = &'a str> + 'a {
    categories
        .iter()
        .filter(move |category| category.domain() == Some(domain))
        .map(|category| category.name().trim())
        .filter(|name| !name.is_empty())
}

fn parse_kind(categories: &[Category]) -> Option<String> {
    category_names(categories, TYPE_DOMAIN)
        .next()
        .map(str::to_owned)
}

/// A blog post's section is its first category. The other categories are loose tags.
fn parse_section(categories: &[Category]) -> Option<String> {
    categories
        .first()
        .map(|category| category.name().trim())
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
}

fn parse_labels(categories: &[Category]) -> Vec<String> {
    let mut labels: Vec<String> = Vec::new();
    for name in category_names(categories, LABEL_DOMAIN) {
        if !labels.iter().any(|product| product == name) {
            labels.push(name.to_owned());
        }
    }
    labels
}

/// Drops the trailing "The post … appeared first on The GitHub Blog." paragraph the blog
/// appends to every body.
fn strip_footer(html: &str) -> &str {
    let html = html.trim_end();
    let Some(start) = html.rfind(FOOTER_START) else {
        return html;
    };
    let footer = &html[start..];
    if footer.ends_with("</p>") && footer.contains(FOOTER_MARKER) {
        html[..start].trim_end()
    } else {
        html
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("fixtures/feed.xml");

    fn feed(items: &[String]) -> String {
        format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
             <rss version=\"2.0\" xmlns:content=\"http://purl.org/rss/1.0/modules/content/\">\
             <channel><title>GitHub Changelog</title>{}</channel></rss>",
            items.concat()
        )
    }

    fn item(guid: &str, link: &str, date: &str, title: &str) -> String {
        format!(
            "<item><title>{title}</title><link>{link}</link><pubDate>{date}</pubDate>\
             <guid isPermaLink=\"false\">{guid}</guid>\
             <description><![CDATA[<p>Body</p>]]></description></item>"
        )
    }

    fn valid_item(guid: &str) -> String {
        item(
            guid,
            "https://blog.github.com/changelog/2026-12-14-x/",
            "Mon, 14 Dec 2026 20:10:38 +0000",
            "Title",
        )
    }

    fn guids(posts: &[FeedPost]) -> Vec<&str> {
        posts.iter().map(|post| post.guid.as_str()).collect()
    }

    #[test]
    fn should_map_fields_from_the_fixture() {
        let posts = parse_feed(Source::Changelog, FIXTURE).unwrap();
        assert_eq!(posts.len(), 4);

        let first = &posts[0];
        assert_eq!(
            first.guid,
            "https://github.blog/changelog/2026-12-14-npm-ending-bypass-2fa-direct-publishing-feb-28-2027-whats-next-ga"
        );
        assert_eq!(
            first.title,
            "npm to end direct publishing with bypass-2FA tokens"
        );
        assert_eq!(
            first.url,
            "https://blog.github.com/changelog/2026-12-14-npm-ending-bypass-2fa-direct-publishing-feb-28-2027-whats-next-ga/"
        );
        assert_eq!(
            first.published_at,
            "2026-12-14T20:10:38Z".parse::<Timestamp>().unwrap()
        );
        assert_eq!(first.kind.as_deref(), Some("Retired"));
        assert_eq!(first.labels, ["Supply Chain Security"]);
        assert!(
            first
                .body_html
                .as_str()
                .contains("<strong>February 28, 2027</strong>")
        );

        assert_eq!(posts[1].kind.as_deref(), Some("Release"));
        assert_eq!(posts[1].labels, ["Copilot", "CLI", "Models"]);

        let video_post = &posts[2];
        assert!(video_post.body_html.as_str().contains(
            "<video src=\"https://blog.github.com/media/changelog/programmatic-tool-calling-in-github-copilot/programmatic-tool-calling.mp4\""
        ));
        assert!(posts[3].body_html.as_str().contains(
            "<img src=\"https://blog.github.com/media/changelog/view-and-remove-organization-access-to-your-npm-packages/image-1.jpg\""
        ));
    }

    #[test]
    fn should_take_type_and_labels_from_their_own_domains() {
        let xml = feed(&[String::from(
            "<item><title>T</title><link>https://github.blog/changelog/x</link>\
             <pubDate>Mon, 14 Dec 2026 20:10:38 +0000</pubDate><guid>g</guid>\
             <category domain=\"changelog-label\"> Copilot </category>\
             <category>Uncategorized</category>\
             <category domain=\"changelog-type\">Improvement</category>\
             <category domain=\"changelog-type\">Release</category>\
             <category domain=\"changelog-label\">CLI</category>\
             <category domain=\"changelog-label\">Copilot</category>\
             <category domain=\"changelog-label\">  </category></item>",
        )]);
        let posts = parse_feed(Source::Changelog, &xml).unwrap();
        assert_eq!(posts[0].kind.as_deref(), Some("Improvement"));
        assert_eq!(posts[0].labels, ["Copilot", "CLI"]);
    }

    #[test]
    fn should_leave_kind_empty_without_a_type_category() {
        let xml = feed(&[String::from(
            "<item><title>T</title><link>https://github.blog/changelog/x</link>\
             <pubDate>Mon, 14 Dec 2026 20:10:38 +0000</pubDate><guid>g</guid>\
             <category domain=\"changelog-label\">Copilot</category></item>",
        )]);
        let posts = parse_feed(Source::Changelog, &xml).unwrap();
        assert_eq!(posts[0].kind, None);
    }

    fn blog_item(guid: &str, categories: &str) -> String {
        format!(
            "<item><title>T</title><link>https://blog.github.com/security/x</link>\
             <pubDate>Mon, 14 Dec 2026 20:10:38 +0000</pubDate><guid>{guid}</guid>\
             {categories}</item>"
        )
    }

    #[test]
    fn should_take_a_blog_kind_from_the_first_category_and_leave_labels_empty() {
        let xml = feed(&[blog_item(
            "g",
            "<category> Security </category><category>AI &amp; ML</category>\
             <category domain=\"changelog-label\">Copilot</category>",
        )]);
        let posts = parse_feed(Source::Blog, &xml).unwrap();
        assert_eq!(posts[0].source, Source::Blog);
        assert_eq!(posts[0].kind.as_deref(), Some("Security"));
        assert!(posts[0].labels.is_empty());
    }

    #[test]
    fn should_skip_a_blog_item_without_a_usable_category() {
        let xml = feed(&[
            blog_item("none", ""),
            blog_item("blank", "<category>  </category>"),
            blog_item("ok", "<category>Engineering</category>"),
        ]);
        assert_eq!(guids(&parse_feed(Source::Blog, &xml).unwrap()), ["ok"]);
    }

    #[test]
    fn should_skip_an_invalid_item_and_keep_its_neighbors() {
        let link = "https://blog.github.com/changelog/2026-12-14-x/";
        let date = "Mon, 14 Dec 2026 20:10:38 +0000";
        let long_guid = "g".repeat(MAX_GUID_BYTES + 1);
        let no_guid =
            format!("<item><title>T</title><link>{link}</link><pubDate>{date}</pubDate></item>");
        let no_date = format!("<item><title>T</title><link>{link}</link><guid>bad</guid></item>");
        let cases: &[(&str, String)] = &[
            (
                "foreign host",
                item("bad", "https://evil.example/changelog/x", date, "T"),
            ),
            (
                "lookalike host",
                item("bad", "https://blog.github.com.evil.example/x", date, "T"),
            ),
            (
                "http link",
                item("bad", "http://blog.github.com/changelog/x", date, "T"),
            ),
            ("unparseable link", item("bad", "not a url", date, "T")),
            ("missing guid", no_guid),
            ("blank guid", item("   ", link, date, "T")),
            ("oversized guid", item(&long_guid, link, date, "T")),
            ("bad date", item("bad", link, "2026-12-14 20:10", "T")),
            ("missing date", no_date),
            ("blank title", item("bad", link, date, "  ")),
        ];
        for (name, bad) in cases {
            let xml = feed(&[valid_item("before"), bad.clone(), valid_item("after")]);
            let posts = parse_feed(Source::Changelog, &xml).unwrap();
            assert_eq!(guids(&posts), ["before", "after"], "{name}");
        }
    }

    #[test]
    fn should_fail_a_feed_only_when_it_has_items_and_none_is_valid() {
        let changed_date_format = item(
            "g",
            "https://blog.github.com/changelog/x/",
            "2026-12-14T20:10:38Z",
            "T",
        );
        let all_invalid = feed(&[changed_date_format.clone(), changed_date_format]);
        assert!(matches!(
            parse_feed(Source::Changelog, &all_invalid),
            Err(ParseError::NoValidItem)
        ));
        assert_eq!(parse_feed(Source::Changelog, &feed(&[])).unwrap(), []);
    }

    #[test]
    fn should_accept_a_link_on_either_blog_host() {
        let date = "Mon, 14 Dec 2026 20:10:38 +0000";
        let xml = feed(&[
            item("a", "https://blog.github.com/changelog/x/", date, "T"),
            item("b", "https://github.blog/changelog/x/", date, "T"),
        ]);
        assert_eq!(
            guids(&parse_feed(Source::Changelog, &xml).unwrap()),
            ["a", "b"]
        );
    }

    #[test]
    fn should_strip_the_footer_from_every_body() {
        let posts = parse_feed(Source::Changelog, FIXTURE).unwrap();
        for post in &posts {
            assert!(!post.body_html.as_str().is_empty(), "{}", post.guid);
            assert!(
                !post.body_html.as_str().contains("appeared first on"),
                "{}",
                post.body_html.as_str()
            );
        }
    }

    #[test]
    fn should_fall_back_to_the_description_and_strip_its_footer() {
        let xml = feed(&[String::from(
            "<item><title>T</title><link>https://github.blog/changelog/x</link>\
             <pubDate>Mon, 14 Dec 2026 20:10:38 +0000</pubDate><guid>g</guid>\
             <description><![CDATA[<p>Summary</p>\n<p>The post <a href=\"https://blog.github.com/changelog/x/\">T</a> appeared first on <a href=\"https://blog.github.com\">The GitHub Blog</a>.</p>\n]]></description></item>",
        )]);
        let posts = parse_feed(Source::Changelog, &xml).unwrap();
        assert_eq!(posts[0].body_html.as_str(), "<p>Summary</p>");
    }

    #[test]
    fn should_keep_an_item_without_a_body() {
        let xml = feed(&[String::from(
            "<item><title>T</title><link>https://github.blog/changelog/x</link>\
             <pubDate>Mon, 14 Dec 2026 20:10:38 +0000</pubDate><guid>g</guid></item>",
        )]);
        let posts = parse_feed(Source::Changelog, &xml).unwrap();
        assert_eq!(posts[0].body_html.as_str(), "");
    }

    #[test]
    fn should_sanitize_the_body() {
        let xml = feed(&[String::from(
            "<item><title>T</title><link>https://github.blog/changelog/x</link>\
             <pubDate>Mon, 14 Dec 2026 20:10:38 +0000</pubDate><guid>g</guid>\
             <content:encoded><![CDATA[<p>Hi</p><script>alert(1)</script>]]></content:encoded></item>",
        )]);
        let posts = parse_feed(Source::Changelog, &xml).unwrap();
        assert_eq!(posts[0].body_html.as_str(), "<p>Hi</p>");
    }

    #[test]
    fn should_reject_malformed_xml() {
        let cases = [
            "<rss version=\"2.0\"><channel><item><title>T</item></channel></rss>",
            "<rss version=\"2.0\"><channel><item><title>T</title",
            "not xml at all",
        ];
        for xml in cases {
            assert!(parse_feed(Source::Changelog, xml).is_err(), "{xml}");
        }
    }
}
