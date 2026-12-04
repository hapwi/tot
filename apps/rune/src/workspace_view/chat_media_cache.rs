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

    pub fn insert(&mut self, key: K, result: Result<Image, String>, mutable_source: bool, now: Instant) {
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
        let until = match (&result, mutable_source) {
            (Err(_), _) => Some(now + RETRY),
            (Ok(_), true) => Some(now + FILE_FRESHNESS),
            (Ok(_), false) => None,
        };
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
        cache.insert(a, Ok(first.clone()), false, now);
        cache.insert(b, Ok(img(130)), false, now);
        assert!(cache.touch(&a, now));
        cache.insert(c, Ok(img(140)), true, now);
        assert_eq!(cache.len(), 2);
        assert_eq!(cache.get(&a, now).unwrap().id(), first.id());
        assert!(cache.get(&b, now).is_none());
        assert!(cache.get(&c, now).is_some());
        assert!(cache.get(&c, now + FILE_FRESHNESS).is_none());
        assert!(!cache.touch(&c, now + FILE_FRESHNESS));
        cache.insert(c, Err("Image missing".into()), true, now);
        assert!(cache.touch(&c, now));
        assert!(!cache.touch(&c, now + RETRY));
        assert_eq!(cache.result(&c, now + RETRY).unwrap().err(), Some("Image missing"));
        assert!(cache.get(&a, now + FILE_FRESHNESS).is_some());
        let updated = img(150);
        cache.insert(c, Ok(updated.clone()), true, now + FILE_FRESHNESS);
        assert_eq!(
            cache.get(&c, now + FILE_FRESHNESS).unwrap().id(),
            updated.id()
        );
    }
}
