use super::{
    models::{Person, PullRequestList, TimelineEntry},
    state::{PullRequestState, PullRequestTab},
};
use crate::work_area_client::{github_avatar_bytes, github_avatar_url};
use reqwest::Url;
use rune::{Image, ImageCache, Latest};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

const AVATAR_CAP: usize = 200;

pub(super) fn person_source(person: Option<&Person>, fallback: bool) -> Option<Url> {
    let person = person?;
    person
        .avatar_url
        .as_deref()
        .and_then(github_avatar_url)
        .or_else(|| {
            (fallback && !person.bot)
                .then(|| login_source(&person.login))
                .flatten()
        })
}

pub(super) fn login_source(login: &str) -> Option<Url> {
    if login.is_empty()
        || login.len() > 39
        || !login
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    {
        return None;
    }
    github_avatar_url(&format!("https://github.com/{login}.png?size=64"))
}

#[derive(Default)]
struct Read {
    url: Option<Url>,
    image: Latest<Option<Image>>,
}

#[derive(Default)]
pub(super) struct PullAvatars {
    images: HashMap<Url, Option<Image>>,
    reads: [Read; 4],
}

impl PullAvatars {
    pub fn set_waker(&self, wake: &rune::Waker) {
        for read in &self.reads {
            read.image.set_waker(wake.clone());
        }
    }

    pub fn get(&self, source: Option<Url>) -> Option<&Image> {
        self.images.get(&source?)?.as_ref()
    }

    pub fn poll(
        &mut self,
        list: Option<&PullRequestList>,
        pull: Option<&PullRequestState>,
    ) -> bool {
        let mut changed = false;
        for read in &mut self.reads {
            if let Some(result) = read.image.take()
                && let Some(url) = read.url.take()
            {
                changed |= result.is_some();
                self.images.insert(url, result);
            }
        }
        let list_sources = || {
            list.into_iter()
                .flat_map(|list| &list.pull_requests)
                .filter_map(|row| person_source(row.author.as_ref(), false))
        };
        let mut sources = Vec::new();
        if let Some(pull) = pull {
            if let Some(pull_detail) = pull.detail.as_ref() {
                sources.extend(person_source(pull_detail.summary.author.as_ref(), true));
                match pull.tab {
                    PullRequestTab::Conversation => sources.extend(
                        pull_detail.timeline.iter().filter_map(|entry| match entry {
                            TimelineEntry::Comment { author, .. }
                            | TimelineEntry::Review { author, .. } => {
                                person_source(author.as_ref(), true)
                            }
                            TimelineEntry::Commit { author, .. } => author.as_deref().and_then(login_source),
                        }),
                    ),
                    PullRequestTab::Commits => sources.extend(
                        pull_detail
                            .commits
                            .iter()
                            .filter_map(|entry| entry.author.as_deref().and_then(login_source)),
                    ),
                    _ => {}
                }
            }
        } else {
            sources.extend(list_sources());
        }
        let mut seen = HashSet::new();
        sources.retain(|url| seen.insert(url.clone()));
        sources.truncate(AVATAR_CAP);

        if self.images.len() > AVATAR_CAP {
            let retain: HashSet<_> = sources
                .iter()
                .cloned()
                .chain(list_sources())
                .take(AVATAR_CAP)
                .collect();
            self.images.retain(|url, _| retain.contains(url));
        }
        let busy: HashSet<_> = self
            .reads
            .iter()
            .filter_map(|read| read.url.clone())
            .collect();
        let wanted = sources
            .into_iter()
            .filter(|url| !self.images.contains_key(url) && !busy.contains(url));
        for (read, url) in self
            .reads
            .iter_mut()
            .filter(|read| read.url.is_none())
            .zip(wanted)
        {
            read.url = Some(url.clone());
            read.image.request(url, |url| {
                let bytes = github_avatar_bytes(url)?;
                let cache = ImageCache::new(Arc::new(|| {}));
                let image = cache.load(bytes);
                image.wait().ok()?;
                let [width, height] = image.size()?;
                (width <= 256 && height <= 256).then_some(image)
            });
        }
        changed
    }
}
