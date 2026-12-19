use url::Url;

pub const ONE_PASSWORD: &str = "aeblfdkhhhdcdjpifhhbdiojplfjncoa";

pub fn auth_only(raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else { return false };
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.path(), "/signin" | "/signin/")
        && url.host_str().is_some_and(|host| {
            [".1password.com", ".1password.ca", ".1password.eu"]
                .iter()
                .any(|suffix| host.ends_with(suffix))
        })
        && url.query_pairs().any(|(key, value)| key == "auth-only" && value == "1")
}

// First-account setup uses tabs.update to return to a privileged ready
// page. Never promote an existing web renderer into an extension renderer.
// Only accept the extension's own completion request for its own setup tab.
pub fn completes_setup(owner: Option<&str>, caller: &str, source: &str, destination: &str) -> bool {
    owner == Some(ONE_PASSWORD)
        && caller == ONE_PASSWORD
        && destination == "chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/app/app.html#/page/ready"
        && auth_only(source)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_owner_can_finish_its_private_setup() {
        let ready = format!("chrome-extension://{ONE_PASSWORD}/app/app.html#/page/ready");
        let login = "https://my.1password.com/signin?auth-only=1";
        let own = Some(ONE_PASSWORD);
        assert!(completes_setup(own, ONE_PASSWORD, login, &ready));
        assert!(auth_only("https://example.1password.ca/signin/?a=example&auth-only=1"));
        assert!(auth_only("https://my.1password.eu/signin?auth-only=1"));
        assert!(!completes_setup(None, ONE_PASSWORD, login, &ready));
        assert!(!completes_setup(Some("another"), ONE_PASSWORD, login, &ready));
        assert!(!completes_setup(own, "another", login, &ready));
        assert!(!completes_setup(own, ONE_PASSWORD, login, &format!("{ready}-other")));
        for page in [
            "https://my.1password.com/signin",
            "https://my.1password.com/signin?auth-only=0",
            "http://my.1password.com/signin?auth-only=1",
            "https://my.1password.com:1234/signin?auth-only=1",
            "https://my.1password.com.evil.test/signin?auth-only=1",
            "https://not1password.com/signin?auth-only=1",
            "https://my.1password.com/home?auth-only=1",
        ] {
            assert!(!completes_setup(own, ONE_PASSWORD, page, &ready), "{page}");
        }
    }
}
