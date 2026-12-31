use rune::Image;
use std::{
    collections::VecDeque,
    time::{Duration, Instant},
};

const RETRY: Duration = Duration::from_secs(10);
const ENTRIES: usize = 64;

struct Entry<K> {
    key: K,
    result: Result<Image, String>,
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
        self.result(key, now)?.ok()
    }

    pub fn result(&self, key: &K, now: Instant) -> Option<Result<&Image, &str>> {
        let entry = self.entries.iter().find(|entry| &entry.key == key)?;
        match &entry.result {
            Ok(image) if entry.until.is_none_or(|until| now < until) => Some(Ok(image)),
            Ok(_) => None,
            Err(error) => Some(Err(error)),
        }
    }

    pub fn images(&self, now: Instant) -> impl Iterator<Item = (&K, &Image)> {
        self.entries.iter().filter_map(move |entry| {
            if entry.until.is_some_and(|until| now >= until) {
                return None;
            }
            Some((&entry.key, entry.result.as_ref().ok()?))
        })
    }

    /// Touching a preview protects it from eviction. Expired failures stay visible during retry.
    pub fn touch(&mut self, key: &K, now: Instant) -> bool {
        let Some(i) = self.entries.iter().position(|entry| &entry.key == key) else {
            return false;
        };
        let entry = self.entries.remove(i).expect("preview exists at index");
        let fresh = entry.until.is_none_or(|until| now < until);
        if !fresh && let Ok(image) = &entry.result {
            self.bytes -= image.decoded_bytes();
        } else {
            self.entries.push_back(entry);
        }
        fresh
    }

    /// Drop images that lookups already refuse. Expired failures stay visible during retry.
    pub fn release_expired(&mut self, now: Instant) {
        self.entries.retain(|entry| match &entry.result {
            Ok(image) if entry.until.is_some_and(|until| now >= until) => {
                self.bytes -= image.decoded_bytes();
                false
            }
            _ => true,
        });
    }

    pub fn insert(&mut self, key: K, result: Result<Image, String>, fresh_for: Option<Duration>, now: Instant) {
        if let Some(i) = self.entries.iter().position(|entry| entry.key == key)
            && let Some(old) = self.entries.remove(i)
            && let Ok(image) = old.result {
            self.bytes -= image.decoded_bytes();
        }
        let result = result.and_then(|image| {
            let bytes = image.decoded_bytes();
            if bytes > self.budget {
                return Err("This image is too large to preview.".into());
            }
            self.bytes += bytes;
            Ok(image)
        });
        let until = if result.is_err() { Some(now + RETRY) } else { fresh_for.map(|ttl| now + ttl) };
        self.entries.push_back(Entry { key, result, until });
        while self.bytes > self.budget || self.entries.len() > ENTRIES {
            let old = self.entries.pop_front().expect("over-budget cache is nonempty");
            if let Ok(image) = old.result {
                self.bytes -= image.decoded_bytes();
            }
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

    const FILE_FRESHNESS: Duration = Duration::from_secs(30);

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
        cache.insert(a, Ok(first.clone()), None, now);
        cache.insert(b, Ok(img(130)), None, now);
        assert!(cache.touch(&a, now));
        cache.insert(c, Ok(img(140)), Some(FILE_FRESHNESS), now);
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.get(&a, now).unwrap().id(), first.id());
        assert!(cache.get(&b, now).is_none());
        assert!(cache.get(&c, now).is_some());
        assert!(cache.get(&c, now + FILE_FRESHNESS).is_none());
        assert!(!cache.touch(&c, now + FILE_FRESHNESS));
        cache.insert(c, Err("Image missing".into()), Some(FILE_FRESHNESS), now);
        assert!(cache.touch(&c, now));
        assert!(!cache.touch(&c, now + RETRY));
        assert_eq!(cache.result(&c, now + RETRY).unwrap().err(), Some("Image missing"));
        assert!(cache.get(&a, now + FILE_FRESHNESS).is_some());
        let updated = img(150);
        cache.insert(c, Ok(updated.clone()), Some(FILE_FRESHNESS), now + FILE_FRESHNESS);
        assert_eq!(
            cache.get(&c, now + FILE_FRESHNESS).unwrap().id(),
            updated.id()
        );
    }

    #[test]
    fn releasing_expired_images_keeps_live_images_failures_and_open_copies() {
        let decoder = ImageCache::new(Arc::new(|| {}));
        let img = |gray| {
            let image = decoder.rgba(4, 4, vec![gray; 64]);
            image.wait().unwrap();
            image
        };
        let now = Instant::now();
        let later = now + FILE_FRESHNESS;
        let expired = img(1);
        let size = expired.decoded_bytes();
        let mut cache = PreviewCache::new(size * 3);
        cache.insert("expired", Ok(expired.clone()), Some(FILE_FRESHNESS), now);
        cache.insert("fresh", Ok(img(2)), Some(FILE_FRESHNESS * 2), now);
        cache.insert("permanent", Ok(img(3)), None, now);
        cache.insert("failed", Err("Image missing".into()), None, now);

        cache.release_expired(later - Duration::from_nanos(1));
        assert_eq!((cache.len(), cache.bytes), (4, size * 3), "nothing reusable is released early");
        cache.release_expired(later);
        assert_eq!((cache.len(), cache.bytes), (3, size * 2));
        assert!(cache.get(&"fresh", later).is_some());
        assert!(cache.get(&"permanent", later).is_some());
        assert_eq!(cache.result(&"failed", later).unwrap().err(), Some("Image missing"));
        assert!(expired.is_ready(), "an open viewer keeps its own copy");

        cache.insert("next", Ok(img(4)), Some(FILE_FRESHNESS), later);
        assert_eq!((cache.len(), cache.bytes), (4, size * 3), "released space is available again");
    }
}
