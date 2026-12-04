use rune::Image;
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const RETRY: Duration = Duration::from_secs(10);
const FILE_FRESHNESS: Duration = Duration::from_secs(30);
const ENTRIES: usize = 64;

struct Entry<K> {
    key: K,
    image: Option<Image>,
    until: Option<Instant>,
}

/// Lives with a single authenticated window. No media bytes are cached on disk.
pub(super) struct PreviewCache<K> {
    entries: VecDeque<Entry<K>>,
    bytes: usize,
    budget: usize,
}

impl<K: PartialEq> PreviewCache<K> {
    pub fn new(budget: usize) -> Self {
        Self {
            entries: VecDeque::new(),
            bytes: 0,
            budget,
        }
    }

    pub fn get(&self, key: &K, now: Instant) -> Option<&Image> {
        self.entries
            .iter()
            .find(|entry| &entry.key == key)
            .filter(|entry| entry.until.is_none_or(|until| now < until))?
            .image
            .as_ref()
    }

    pub fn images(&self, now: Instant) -> impl Iterator<Item = (&K, &Image)> {
        self.entries.iter().filter_map(move |entry| {
            if entry.until.is_some_and(|until| now >= until) {
                return None;
            }
            Some((&entry.key, entry.image.as_ref()?))
        })
    }

    /// A still-valid success or failure needs no work. Touching it protects visible
    /// previews from eviction when another conversation loads.
    pub fn touch(&mut self, key: &K, now: Instant) -> bool {
        let Some(i) = self.entries.iter().position(|entry| &entry.key == key) else {
            return false;
        };
        let entry = self.entries.remove(i).expect("preview exists at index");
        if entry.until.is_some_and(|until| now >= until) {
            self.bytes -= entry.image.as_ref().map_or(0, Image::decoded_bytes);
            return false;
        }
        self.entries.push_back(entry);
        true
    }

    pub fn insert(&mut self, key: K, image: Option<Image>, mutable_source: bool, now: Instant) {
        if let Some(i) = self.entries.iter().position(|entry| entry.key == key)
            && let Some(old) = self.entries.remove(i)
        {
            self.bytes -= old.image.as_ref().map_or(0, Image::decoded_bytes);
        }
        let bytes = image.as_ref().map_or(0, Image::decoded_bytes);
        let image = image.filter(|_| bytes <= self.budget);
        let until = match (&image, mutable_source) {
            (None, _) => Some(now + RETRY),
            (Some(_), true) => Some(now + FILE_FRESHNESS),
            (Some(_), false) => None,
        };
        if image.is_some() {
            self.bytes += bytes;
        }
        self.entries.push_back(Entry { key, image, until });
        while self.bytes > self.budget || self.entries.len() > ENTRIES {
            let old = self
                .entries
                .pop_front()
                .expect("over-budget cache is nonempty");
            self.bytes -= old.image.as_ref().map_or(0, Image::decoded_bytes);
        }
    }

    #[cfg(test)]
    fn len(&self) -> usize {
        self.entries.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use rune::ImageCache;
    use std::sync::Arc;

    #[test]
    fn chat_previews_respect_budget_identity_and_freshness() {
        let decoder = ImageCache::new(Arc::new(|| {}));
        let img = |gray| {
            let image = decoder.rgba(4, 4, vec![gray; 64]);
            image.wait().unwrap();
            image
        };
        let first = img(120);
        let now = Instant::now();
        let mut cache = PreviewCache::new(first.decoded_bytes() * 2);
        let a = ("main", "same-id");
        let b = ("project", "same-id");
        let c = ("worker", "same-id");
        cache.insert(a, Some(first.clone()), false, now);
        cache.insert(b, Some(img(130)), false, now);
        assert!(cache.touch(&a, now));
        cache.insert(c, Some(img(140)), true, now);
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.get(&a, now).unwrap().id(), first.id());
        assert!(cache.get(&b, now).is_none());
        assert!(cache.get(&c, now).is_some());
        assert!(cache.get(&c, now + FILE_FRESHNESS).is_none());
        assert!(!cache.touch(&c, now + FILE_FRESHNESS));
        cache.insert(c, None, true, now);
        assert!(cache.touch(&c, now));
        assert!(!cache.touch(&c, now + RETRY));
        assert!(cache.get(&a, now + FILE_FRESHNESS).is_some());
        let updated = img(150);
        cache.insert(c, Some(updated.clone()), true, now + FILE_FRESHNESS);
        assert_eq!(
            cache.get(&c, now + FILE_FRESHNESS).unwrap().id(),
            updated.id()
        );
    }
}
