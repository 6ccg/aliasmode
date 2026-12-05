//! In-memory link queue and initial window reveal state.
use serde::Serialize;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct PendingUrl {
    pub id: u64,
    pub url: String,
}

#[derive(Default)]
pub struct UrlQueue {
    pending: Vec<PendingUrl>,
    #[cfg(any(target_os = "macos", windows, test))]
    next_id: u64,
}

impl UrlQueue {
    #[cfg(any(target_os = "macos", windows, test))]
    pub fn push(&mut self, url: String) -> bool {
        if self.pending.len() >= 100 {
            return false;
        }
        self.next_id += 1;
        self.pending.push(PendingUrl {
            id: self.next_id,
            url,
        });
        true
    }

    pub fn pending(&self) -> &[PendingUrl] {
        &self.pending
    }

    pub fn is_empty(&self) -> bool {
        self.pending.is_empty()
    }

    pub fn dismiss(&mut self, id: u64) {
        if self.pending.first().is_some_and(|item| item.id == id) {
            self.pending.remove(0);
        }
    }

    #[cfg(any(target_os = "macos", windows, test))]
    pub fn dismiss_head(&mut self) {
        if !self.pending.is_empty() {
            self.pending.remove(0);
        }
    }
}

/// One initial dashboard reveal, independent of the chooser queue lifetime.
#[derive(Default)]
#[cfg(any(target_os = "macos", windows, test))]
pub struct LaunchVisibility {
    pub page_loaded: bool,
    pub link_received: bool,
    decided: bool,
}

#[cfg(any(target_os = "macos", windows, test))]
impl LaunchVisibility {
    pub fn take_initial_reveal(&mut self, background: bool) -> bool {
        if self.decided || !self.page_loaded {
            return false;
        }
        self.decided = true;
        !background && !self.link_received
    }
}

#[cfg(test)]
mod tests {
    use super::{LaunchVisibility, UrlQueue};

    #[test]
    fn duplicate_links_get_distinct_ids_and_consume_in_order() {
        let mut queue = UrlQueue::default();
        assert!(queue.push("https://example.com".into()));
        assert!(queue.push("https://example.com".into()));
        let first = queue.pending()[0].id;
        let second = queue.pending()[1].id;
        assert_ne!(first, second);
        queue.dismiss(second);
        assert_eq!(queue.pending().len(), 2);
        queue.dismiss(first);
        assert_eq!(queue.pending().len(), 1);
        assert_eq!(queue.pending()[0].id, second);
        queue.dismiss_head();
        assert!(queue.is_empty());
    }

    #[test]
    fn launch_reveal_waits_for_page_load_and_suppresses_when_link_received() {
        let mut plain = LaunchVisibility::default();
        assert!(!plain.take_initial_reveal(false));
        plain.page_loaded = true;
        assert!(plain.take_initial_reveal(false));
        assert!(!plain.take_initial_reveal(false));

        let mut link = LaunchVisibility {
            page_loaded: true,
            link_received: true,
            ..Default::default()
        };
        assert!(!link.take_initial_reveal(false));
    }
}
