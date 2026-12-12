use std::collections::BTreeSet;
fn domain(text: &str) -> Option<&str> {
    (text.len() <= 253
        && text.contains('.')
        && text.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && label.as_bytes()[0].is_ascii_alphanumeric()
                && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
                && label
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        && text.bytes().any(|b| b.is_ascii_alphabetic()))
    .then_some(text)
}
fn beneath(child: &str, parent: &str) -> bool {
    child == parent
        || child
            .strip_suffix(parent)
            .is_some_and(|prefix| prefix.ends_with('.'))
}
pub fn domains(lists: &str) -> Result<BTreeSet<String>, String> {
    let mut ads = BTreeSet::new();
    let mut trackers = BTreeSet::new();
    let mut exceptions = BTreeSet::new();
    let mut privacy = false;
    for line in lists.lines().map(str::trim) {
        if line == "! Title: EasyPrivacy" {
            privacy = true;
        }
        if let Some(host) = line
            .strip_prefix("||")
            .and_then(|line| line.strip_suffix('^'))
            .and_then(domain)
        {
            if privacy {
                trackers.insert(host.to_ascii_lowercase());
            } else {
                ads.insert(host.to_ascii_lowercase());
            }
        } else if let Some(allow) = line.strip_prefix("@@") {
            // Don't overblock a whole parent if there is even a path-specific exception.
            let target = allow
                .strip_prefix("||")
                .or_else(|| allow.strip_prefix("|https://"))
                .or_else(|| allow.strip_prefix("|http://"));
            if let Some(host) = target
                .and_then(|target| target.split(['^', '/', '$', ':', '?', '#']).next())
                .and_then(domain)
            {
                exceptions.insert(host.to_ascii_lowercase());
            }
        }
    }
    let preserve = |host: &String| {
        !exceptions
            .iter()
            .any(|exception| beneath(host, exception) || beneath(exception, host))
    };
    // Keep cold-start compilation bounded and always give the privacy list its own budget.
    let mut domains: BTreeSet<_> = trackers.into_iter().filter(preserve).take(7500).collect();
    domains.extend(ads.into_iter().filter(preserve).take(7500));
    if domains.is_empty() {
        return Err("The packaged browser filter is empty.".into());
    }
    Ok(domains)
}
