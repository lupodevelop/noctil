//! Shadow map atlas: square power-of-two slots handed out to lights by
//! priority, kept across frames so a shadow is rendered again only when its
//! slot is new.
//!
//! Slots come from a buddy allocator (a slot splits into four, four free
//! buddies merge back), so space freed in any order is never lost. A light
//! keeps its slot while it asks for the same size or one level less, and
//! stays cached when it is not requested until the space is needed.
//!
//! When the wishes of a frame add up to more than the atlas, the biggest
//! slots are halved first, lowest priority first, until they fit: every
//! light keeps a shadow at a lower resolution rather than some losing it.
//! A light already holding its slot counts as `HOLD` times its priority
//! there, so lights at about the same priority do not take turns. Only when
//! all are at the smallest size do the lowest priorities go without.
//! Within that budget, a request that does not fit takes the space of the
//! least recently used cached slots first, then of lower-priority requests
//! of the same frame. Only then does it shrink further.

use std::collections::HashMap;

/// Priority factor of a light that keeps its slot when the atlas is short.
pub const HOLD: f32 = 1.25;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct ShadowRequest {
    pub id: u32,
    /// Wanted slot size in texels, rounded up to a power of two and clamped
    /// to the atlas limits.
    pub size: u32,
    /// Higher is served first.
    pub priority: f32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ShadowSlot {
    pub id: u32,
    pub x: u32,
    pub y: u32,
    /// 0 when the light gets no slot.
    pub size: u32,
    /// The slot is new this frame: its shadow must be rendered.
    pub fresh: bool,
}

#[derive(Clone, Copy)]
struct Resident {
    x: u32,
    y: u32,
    size: u32,
    last_used: u64,
    /// Priority of this frame's request for the slot, until it is served.
    /// A pending slot may be evicted by a higher-priority request.
    pending: Option<f32>,
}

impl Resident {
    /// Whether the slot shares texels with the block of `size` at `(x, y)`.
    fn overlaps(&self, x: u32, y: u32, size: u32) -> bool {
        self.x < x + size && x < self.x + self.size && self.y < y + size && y < self.y + self.size
    }
}

pub struct ShadowAtlas {
    size: u32,
    min_slot: u32,
    /// Free blocks per level. Level 0 is the whole atlas.
    free: Vec<Vec<(u32, u32)>>,
    residents: HashMap<u32, Resident>,
    frame: u64,
    slots: Vec<ShadowSlot>,
}

impl ShadowAtlas {
    pub fn new(size: u32, min_slot: u32) -> Self {
        assert!(size.is_power_of_two() && min_slot.is_power_of_two() && min_slot <= size);
        let levels = (size / min_slot).trailing_zeros() as usize + 1;
        let mut free = vec![Vec::new(); levels];
        free[0].push((0, 0));
        Self {
            size,
            min_slot,
            free,
            residents: HashMap::new(),
            frame: 0,
            slots: Vec::new(),
        }
    }

    /// Whether `id` still has a slot, served or cached: a light not requested
    /// keeps its shadow until another light takes the space.
    pub fn holds(&self, id: u32) -> bool {
        self.residents.contains_key(&id)
    }

    /// One slot per request, in request order. Ids must be unique.
    pub fn update(&mut self, requests: &[ShadowRequest]) -> &[ShadowSlot] {
        self.frame += 1;
        for r in requests {
            if let Some(res) = self.residents.get_mut(&r.id) {
                res.pending = Some(r.priority);
            }
        }

        let mut order: Vec<usize> = (0..requests.len()).collect();
        order.sort_by(|&a, &b| {
            requests[b]
                .priority
                .total_cmp(&requests[a].priority)
                .then(requests[a].id.cmp(&requests[b].id))
        });

        let targets = self.fit(requests);
        // Slots that must shrink or go make room before anyone allocates.
        for (r, &target) in requests.iter().zip(&targets) {
            if let Some(&old) = self.residents.get(&r.id)
                && old.size > target
            {
                self.residents.remove(&r.id);
                self.release(old.x, old.y, old.size);
            }
        }

        self.slots.clear();
        self.slots.resize(requests.len(), ShadowSlot::default());
        for idx in order {
            let r = requests[idx];
            let want = targets[idx];
            self.slots[idx] = if want == 0 {
                ShadowSlot {
                    id: r.id,
                    ..Default::default()
                }
            } else if self.residents.contains_key(&r.id) {
                self.serve_held(&r, want)
            } else {
                // A held slot evicted earlier this frame comes back no
                // bigger than the wish.
                self.serve_new(&r, want.min(self.wish(&r)))
            };
        }
        &self.slots
    }

    /// Serves a light that holds a slot: grows it towards `want` when room
    /// can be made, else keeps it as it is. Only slots up to the target are
    /// still resident at this point, so the slot never shrinks here.
    fn serve_held(&mut self, r: &ShadowRequest, want: u32) -> ShadowSlot {
        let res = self
            .residents
            .get_mut(&r.id)
            .expect("held slot is resident");
        res.pending = None;
        res.last_used = self.frame;
        let old = *res;
        let mut s = want.max(old.size);
        while s > old.size {
            if let Some((x, y)) = self.allocate_evicting(s, r.priority, Some(r.id)) {
                // The move may have evicted the old slot along the way.
                if self.residents.remove(&r.id).is_some() {
                    self.release(old.x, old.y, old.size);
                }
                self.residents.insert(
                    r.id,
                    Resident {
                        x,
                        y,
                        size: s,
                        ..old
                    },
                );
                return ShadowSlot {
                    id: r.id,
                    x,
                    y,
                    size: s,
                    fresh: true,
                };
            }
            s /= 2;
        }
        ShadowSlot {
            id: r.id,
            x: old.x,
            y: old.y,
            size: old.size,
            fresh: false,
        }
    }

    /// Serves a light without a slot at `size`, halving down to `min_slot`
    /// until a block can be had. Size 0 when none can.
    fn serve_new(&mut self, r: &ShadowRequest, mut size: u32) -> ShadowSlot {
        loop {
            if let Some((x, y)) = self.allocate_evicting(size, r.priority, None) {
                self.residents.insert(
                    r.id,
                    Resident {
                        x,
                        y,
                        size,
                        last_used: self.frame,
                        pending: None,
                    },
                );
                return ShadowSlot {
                    id: r.id,
                    x,
                    y,
                    size,
                    fresh: true,
                };
            }
            if size == self.min_slot {
                return ShadowSlot {
                    id: r.id,
                    ..Default::default()
                };
            }
            size /= 2;
        }
    }

    /// Requested size rounded up to a power of two within the atlas limits.
    fn wish(&self, r: &ShadowRequest) -> u32 {
        r.size
            .max(1)
            .next_power_of_two()
            .clamp(self.min_slot, self.size)
    }

    /// Slot size each request is allocated at: its wish, or the slot it
    /// holds when that is at most one level bigger (so a light drifting back
    /// and forth across a size boundary is rendered once, not at every
    /// crossing), halved as described in the module docs until all fit.
    fn fit(&self, requests: &[ShadowRequest]) -> Vec<u32> {
        let mut targets: Vec<u32> = requests
            .iter()
            .map(|r| {
                let want = self.wish(r);
                match self.residents.get(&r.id) {
                    Some(old) if old.size >= want && old.size <= want * 2 => old.size,
                    _ => want,
                }
            })
            .collect();
        let capacity = u64::from(self.size).pow(2);
        let mut total: u64 = targets.iter().map(|&t| u64::from(t).pow(2)).sum();
        // Halving order: lowest priority first, a held slot counting `HOLD`
        // times its priority, ties in reverse of serving order.
        let held = |i: usize, size: u32| {
            self.residents
                .get(&requests[i].id)
                .is_some_and(|r| r.size == size)
        };
        let key = |i: usize, size: u32| {
            let r = &requests[i];
            (
                r.priority * if held(i, size) { HOLD } else { 1.0 },
                std::cmp::Reverse(r.id),
            )
        };
        let by_key = |size: u32| {
            move |&a: &usize, &b: &usize| {
                let (ka, kb) = (key(a, size), key(b, size));
                ka.0.total_cmp(&kb.0).then(ka.1.cmp(&kb.1))
            }
        };
        let mut size = self.size;
        while size > self.min_slot {
            let mut at: Vec<usize> = (0..requests.len())
                .filter(|&i| targets[i] == size)
                .collect();
            at.sort_by(by_key(size));
            for i in at {
                if total <= capacity {
                    break;
                }
                targets[i] = size / 2;
                total -= 3 * u64::from(size / 2).pow(2);
            }
            size /= 2;
        }
        let mut all: Vec<usize> = (0..requests.len()).collect();
        all.sort_by(by_key(self.min_slot));
        for i in all {
            if total <= capacity {
                break;
            }
            total -= u64::from(targets[i]).pow(2);
            targets[i] = 0;
        }
        targets
    }

    fn level(&self, size: u32) -> usize {
        (self.size / size).trailing_zeros() as usize
    }

    fn allocate(&mut self, size: u32) -> Option<(u32, u32)> {
        let level = self.level(size);
        if let Some(block) = self.free[level].pop() {
            return Some(block);
        }
        if level == 0 {
            return None;
        }
        let (x, y) = self.allocate(size * 2)?;
        self.free[level].extend([(x + size, y), (x, y + size), (x + size, y + size)]);
        Some((x, y))
    }

    fn release(&mut self, x: u32, y: u32, size: u32) {
        // The whole atlas has no buddies free beside it, so the merge never
        // fires at the top level.
        let level = self.level(size);
        let (px, py) = (x - x % (size * 2), y - y % (size * 2));
        let buddies = [
            (px, py),
            (px + size, py),
            (px, py + size),
            (px + size, py + size),
        ];
        let free = &self.free[level];
        if buddies
            .iter()
            .filter(|&&b| b != (x, y))
            .all(|b| free.contains(b))
        {
            self.free[level].retain(|b| !buddies.contains(b));
            self.release(px, py, size * 2);
            return;
        }
        self.free[level].push((x, y));
    }

    /// Allocates a block of `size`, evicting if needed. Among the aligned
    /// blocks that can be freed it takes the cheapest: the fewest slots of
    /// pending requests, then the fewest cached slots, then the one whose
    /// slots were all last used longest ago, then the first in row order. A
    /// block can be freed when every slot in it is cached or pending with a
    /// lower priority, or is the slot of `own`, the light being moved to a
    /// bigger slot. Nothing is evicted when no block can be freed.
    fn allocate_evicting(
        &mut self,
        size: u32,
        priority: f32,
        own: Option<u32>,
    ) -> Option<(u32, u32)> {
        if let Some(block) = self.allocate(size) {
            return Some(block);
        }
        let frame = self.frame;
        let evictable =
            |r: &Resident| r.last_used < frame && r.pending.is_none_or(|p| p < priority);
        // No block fits when the space that can be freed is smaller than one:
        // the common case once the atlas is full of slots served this frame,
        // settled here without the scan below.
        let held: u64 = self
            .residents
            .iter()
            .filter(|&(&id, r)| Some(id) != own && !evictable(r))
            .map(|(_, r)| u64::from(r.size).pow(2))
            .sum();
        if u64::from(self.size).pow(2) - held < u64::from(size).pow(2) {
            return None;
        }
        // Scans every aligned block against every slot. Index the slots if
        // that shows in profiles.
        let blocks = self.size / size;
        let best = (0..blocks * blocks)
            .filter_map(|b| {
                let (x0, y0) = (b % blocks * size, b / blocks * size);
                let mut cost = (0u32, 0u32, 0u64, b);
                for (&id, r) in &self.residents {
                    if !r.overlaps(x0, y0, size) || Some(id) == own {
                        continue;
                    }
                    if !evictable(r) {
                        return None;
                    }
                    if r.pending.is_some() {
                        cost.0 += 1;
                    } else {
                        cost.1 += 1;
                    }
                    cost.2 = cost.2.max(r.last_used);
                }
                Some((cost, x0, y0))
            })
            .min_by_key(|&(cost, _, _)| cost);
        let (_, x0, y0) = best?;
        let victims: Vec<u32> = self
            .residents
            .iter()
            .filter(|(_, r)| r.overlaps(x0, y0, size))
            .map(|(&id, _)| id)
            .collect();
        for id in victims {
            let r = self.residents.remove(&id).expect("victim is resident");
            self.release(r.x, r.y, r.size);
        }
        self.allocate(size)
    }
}
