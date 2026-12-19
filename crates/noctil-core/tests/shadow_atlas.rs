use noctil_core::shadow_atlas::{HOLD, ShadowAtlas, ShadowRequest, ShadowSlot};
use proptest::prelude::*;

fn request(id: u32, size: u32, priority: f32) -> ShadowRequest {
    ShadowRequest { id, size, priority }
}

fn overlap(a: &ShadowSlot, b: &ShadowSlot) -> bool {
    a.x < b.x + b.size && b.x < a.x + a.size && a.y < b.y + b.size && b.y < a.y + a.size
}

#[test]
fn a_light_keeps_its_slot_while_it_asks_for_the_same_size() {
    let mut atlas = ShadowAtlas::new(1024, 64);
    let first = atlas.update(&[request(7, 256, 1.0)])[0];
    assert_eq!((first.id, first.size, first.fresh), (7, 256, true));
    let again = atlas.update(&[request(7, 256, 1.0)])[0];
    assert_eq!(
        (again.x, again.y, again.size, again.fresh),
        (first.x, first.y, 256, false)
    );
}

#[test]
fn a_size_two_levels_away_is_a_new_slot() {
    for (from, to) in [(128, 512), (512, 128)] {
        let mut atlas = ShadowAtlas::new(1024, 64);
        atlas.update(&[request(1, from, 1.0)]);
        let moved = atlas.update(&[request(1, to, 1.0)])[0];
        assert_eq!((moved.size, moved.fresh), (to, true), "{from} to {to}");
    }
}

#[test]
fn a_slot_is_kept_just_below_the_boundary() {
    let mut atlas = ShadowAtlas::new(1024, 64);
    let first = atlas.update(&[request(1, 512, 1.0)])[0];
    let kept = atlas.update(&[request(1, 256, 1.0)])[0];
    assert_eq!(
        (kept.x, kept.y, kept.size, kept.fresh),
        (first.x, first.y, 512, false)
    );
}

#[test]
fn a_wish_swinging_across_a_boundary_renders_once() {
    let mut atlas = ShadowAtlas::new(1024, 64);
    atlas.update(&[request(1, 256, 1.0)]);
    let renders = (0..10)
        .map(|frame| atlas.update(&[request(1, if frame % 2 == 0 { 257 } else { 255 }, 1.0)])[0])
        .filter(|slot| slot.fresh)
        .count();
    assert_eq!(renders, 1);
}

#[test]
fn a_slot_shrinks_after_the_camera_moves_past_the_margin() {
    let mut atlas = ShadowAtlas::new(1024, 64);
    atlas.update(&[request(1, 257, 1.0)]);
    let near_boundary = atlas.update(&[request(1, 225, 1.0)])[0];
    assert_eq!((near_boundary.size, near_boundary.fresh), (512, false));
    let farther = atlas.update(&[request(1, 224, 1.0)])[0];
    assert_eq!((farther.size, farther.fresh), (256, true));
    let back = atlas.update(&[request(1, 256, 1.0)])[0];
    assert_eq!((back.size, back.fresh), (256, false));
}

#[test]
fn sizes_are_rounded_up_to_a_power_of_two_within_the_limits() {
    for (wish, size) in [(300, 512), (5000, 1024), (1, 64), (0, 64), (256, 256)] {
        let mut atlas = ShadowAtlas::new(1024, 64);
        assert_eq!(
            atlas.update(&[request(1, wish, 1.0)])[0].size,
            size,
            "wish {wish}"
        );
    }
}

#[test]
fn an_atlas_too_small_for_every_wish_shrinks_slots_before_dropping_any() {
    let mut atlas = ShadowAtlas::new(1024, 256);
    let wishes = [512, 512, 512, 256, 512, 512, 512, 512];
    let requests: Vec<_> = wishes
        .iter()
        .enumerate()
        .map(|(i, &w)| request(i as u32, w, 10.0 - i as f32))
        .collect();
    let sizes: Vec<_> = atlas.update(&requests).iter().map(|s| s.size).collect();
    assert_eq!(sizes, [512, 512, 256, 256, 256, 256, 256, 256]);
}

#[test]
fn only_lights_beyond_room_at_the_smallest_size_go_without() {
    let mut atlas = ShadowAtlas::new(512, 256);
    let requests: Vec<_> = (0..5).map(|i| request(i, 512, 10.0 - i as f32)).collect();
    let sizes: Vec<_> = atlas.update(&requests).iter().map(|s| s.size).collect();
    assert_eq!(sizes, [256, 256, 256, 256, 0]);
}

#[test]
fn lights_trading_places_in_priority_keep_their_slots() {
    // Seventeen lights each want a quarter of the atlas side: one must take
    // less. Two of them swap order by a hair every frame, as lights at about
    // the same distance do while the camera moves.
    let mut atlas = ShadowAtlas::new(4096, 64);
    let frame = |swap: bool| -> Vec<ShadowRequest> {
        (0..17)
            .map(|i| {
                let p = match (i, swap) {
                    (15, false) | (16, true) => 0.54,
                    (15, true) | (16, false) => 0.53,
                    _ => 1.0,
                };
                request(i, 1024, p)
            })
            .collect()
    };
    atlas.update(&frame(false));
    for k in 0..20 {
        let slots = atlas.update(&frame(k % 2 == 0)).to_vec();
        assert!(
            slots.iter().all(|s| s.size > 0 && !s.fresh),
            "frame {k}: {slots:?}"
        );
    }
}

#[test]
fn a_light_out_of_view_stays_cached_while_there_is_room() {
    let mut atlas = ShadowAtlas::new(1024, 64);
    let a = atlas.update(&[request(1, 256, 1.0)])[0];
    atlas.update(&[request(2, 256, 1.0)]);
    let back = atlas.update(&[request(1, 256, 1.0)])[0];
    assert_eq!((back.x, back.y, back.fresh), (a.x, a.y, false));
}

#[test]
fn a_light_holds_its_slot_until_it_is_evicted() {
    let mut atlas = ShadowAtlas::new(512, 256);
    assert!(!atlas.holds(1));
    atlas.update(&[request(1, 512, 1.0)]);
    atlas.update(&[]);
    assert!(atlas.holds(1));
    atlas.update(&[request(2, 512, 0.1)]);
    assert!(!atlas.holds(1));
    assert!(atlas.holds(2));
}

#[test]
fn a_cached_light_gives_way_to_a_requested_one() {
    let mut atlas = ShadowAtlas::new(512, 256);
    atlas.update(&[request(1, 512, 1.0)]);
    let b = atlas.update(&[request(2, 512, 0.1)])[0];
    assert_eq!((b.size, b.fresh), (512, true));
    assert!(atlas.update(&[request(1, 512, 1.0)])[0].fresh);
}

#[test]
fn a_lower_priority_never_evicts_a_slot_already_served() {
    let mut atlas = ShadowAtlas::new(512, 256);
    let slots = atlas
        .update(&[request(1, 256, 9.0), request(2, 512, 1.0)])
        .to_vec();
    assert_eq!((slots[0].size, slots[1].size), (256, 256));
}

/// Two 512 lights fill half of a 1024 atlas, 3 (512) and 4 (256) a quadrant
/// each. Returns the slots of `next`, the frame after.
fn contend(atlas: &mut ShadowAtlas, next: &[ShadowRequest]) -> Vec<ShadowSlot> {
    atlas.update(&[
        request(1, 512, 9.0),
        request(2, 512, 9.0),
        request(3, 512, 5.0),
        request(4, 256, 5.0),
    ]);
    atlas.update(next).to_vec()
}

#[test]
fn eviction_takes_a_cached_slot_before_a_requested_one() {
    let mut atlas = ShadowAtlas::new(1024, 256);
    // 3 is cached (not asked for), and 4 is asked for with a lower priority than 5.
    let slots = contend(
        &mut atlas,
        &[
            request(1, 512, 9.0),
            request(2, 512, 9.0),
            request(5, 512, 3.0),
            request(4, 256, 1.0),
        ],
    );
    assert_eq!(slots[2].size, 512);
    assert!(
        !slots[3].fresh,
        "the requested slot was evicted: {:?}",
        slots[3]
    );
}

#[test]
fn eviction_takes_the_least_recently_used_cached_slot() {
    let mut atlas = ShadowAtlas::new(1024, 256);
    let first = contend(
        &mut atlas,
        &[
            request(1, 512, 9.0),
            request(2, 512, 9.0),
            request(3, 512, 5.0),
            request(4, 256, 5.0),
        ],
    );
    // 4 was used one frame later than 3, which goes first.
    atlas.update(&[
        request(1, 512, 9.0),
        request(2, 512, 9.0),
        request(4, 256, 5.0),
    ]);
    let slots = atlas
        .update(&[
            request(1, 512, 9.0),
            request(2, 512, 9.0),
            request(6, 512, 3.0),
        ])
        .to_vec();
    assert_eq!(
        (slots[2].x, slots[2].y, slots[2].size),
        (first[2].x, first[2].y, 512)
    );
    let back = atlas
        .update(&[
            request(1, 512, 9.0),
            request(2, 512, 9.0),
            request(6, 512, 3.0),
            request(4, 256, 5.0),
        ])
        .to_vec();
    assert!(!back[3].fresh);
}

#[test]
fn a_held_slot_shrinks_to_make_room_for_an_equal_newcomer() {
    let mut atlas = ShadowAtlas::new(512, 256);
    atlas.update(&[request(1, 512, 1.0)]);
    let slots = atlas
        .update(&[request(0, 512, 1.0), request(1, 512, 1.0)])
        .to_vec();
    assert_eq!((slots[0].size, slots[1].size), (256, 256));
}

#[test]
fn a_held_slot_is_kept_against_a_slightly_higher_newcomer() {
    let mut atlas = ShadowAtlas::new(1024, 256);
    // Five lights want a quarter each: two must halve. The newcomer, only a
    // little ahead, halves rather than push a second holder out of its slot.
    let held: Vec<_> = (0..4).map(|i| request(i, 512, 1.0)).collect();
    atlas.update(&held);
    let mut next = held.clone();
    next.push(request(9, 512, 1.1));
    let slots = atlas.update(&next).to_vec();
    assert_eq!(slots[4].size, 256);
    let kept = slots[..4]
        .iter()
        .filter(|s| s.size == 512 && !s.fresh)
        .count();
    assert_eq!(kept, 3, "{slots:?}");
}

#[test]
fn a_held_slot_gives_way_to_a_much_higher_newcomer() {
    let mut atlas = ShadowAtlas::new(1024, 256);
    // Five lights want a quarter each: the hold is a margin on the holder's
    // priority, so a newcomer three times ahead keeps its full size.
    let held: Vec<_> = (0..4).map(|i| request(i, 512, 0.1)).collect();
    atlas.update(&held);
    let mut next = held.clone();
    next.push(request(9, 512, 0.3));
    assert_eq!(atlas.update(&next)[4].size, 512);
}

#[test]
fn newcomers_below_the_hold_go_without_when_even_the_smallest_slots_run_out() {
    let mut atlas = ShadowAtlas::new(128, 64);
    let held: Vec<_> = (0..4).map(|i| request(i, 64, 0.5)).collect();
    atlas.update(&held);
    let mut next = held.clone();
    next.extend([request(8, 64, 0.55), request(9, 64, 0.56)]);
    let slots = atlas.update(&next).to_vec();
    assert_eq!((slots[4].size, slots[5].size), (0, 0));
    assert_eq!((slots[4].id, slots[5].id), (8, 9));
    assert!(
        slots[..4].iter().all(|s| s.size == 64 && !s.fresh),
        "{slots:?}"
    );
}

#[test]
fn a_slot_waiting_to_be_served_is_not_evicted_for_an_equal_priority() {
    let mut atlas = ShadowAtlas::new(512, 128);
    // Two quarters hold 256 slots, one holds four 128 slots, 12 the last.
    let quarters = [request(10, 256, 9.0), request(11, 256, 9.0)];
    let small: Vec<_> = (1..5).map(|i| request(i, 128, 5.0)).collect();
    let mut first = quarters.to_vec();
    first.push(request(12, 256, 9.0));
    first.extend(&small);
    atlas.update(&first);
    // 7 takes 12's quarter, and 4 is left cached.
    let mut second = quarters.to_vec();
    second.extend(&small);
    second.push(request(7, 128, 1.0));
    atlas.update(&second);
    // 0 is served before 7, which has the same priority: no free quarter is
    // left unless 7's is taken, so 0 settles for a smaller slot.
    let mut third = quarters.to_vec();
    third.extend(&small[..3]);
    third.extend([request(0, 256, 1.0), request(7, 128, 1.0)]);
    let slots = atlas.update(&third).to_vec();
    assert!(!slots[6].fresh, "{slots:?}");
    assert_eq!(slots[5].size, 128);
}

#[test]
fn eviction_takes_the_block_with_fewer_cached_slots() {
    let mut atlas = ShadowAtlas::new(1024, 256);
    // 1 and 2 hold two quadrants, 3 the third alone, 4 and 5 share the last.
    // When 6 comes, 3 is one cached slot and 4 and 5 are two.
    atlas.update(&[
        request(1, 512, 9.0),
        request(2, 512, 9.0),
        request(3, 512, 5.0),
        request(4, 256, 5.0),
        request(5, 256, 5.0),
    ]);
    atlas.update(&[
        request(1, 512, 9.0),
        request(2, 512, 9.0),
        request(6, 512, 3.0),
    ]);
    let back = atlas.update(&[
        request(1, 512, 9.0),
        request(2, 512, 9.0),
        request(6, 512, 3.0),
        request(4, 256, 5.0),
        request(5, 256, 5.0),
    ]);
    assert!(!back[3].fresh && !back[4].fresh, "{back:?}");
}

#[test]
fn a_request_takes_the_only_block_that_can_be_freed() {
    let mut atlas = ShadowAtlas::new(1024, 256);
    atlas.update(&[
        request(1, 512, 9.0),
        request(2, 512, 9.0),
        request(3, 512, 9.0),
        request(4, 512, 9.0),
    ]);
    // 4 is cached, and its quadrant is exactly the space a new 512 slot needs.
    let slots = atlas.update(&[
        request(1, 512, 9.0),
        request(2, 512, 9.0),
        request(3, 512, 9.0),
        request(5, 512, 1.0),
    ]);
    assert_eq!((slots[3].size, slots[3].fresh), (512, true));
}

#[test]
fn a_growing_light_counts_its_own_slot_as_free_space() {
    let mut atlas = ShadowAtlas::new(512, 256);
    atlas.update(&[request(1, 256, 1.0), request(2, 256, 1.0)]);
    atlas.update(&[request(1, 256, 1.0)]);
    // Growing to the whole atlas takes 1's own quadrant and 2's cached one.
    let grown = atlas.update(&[request(1, 512, 1.0)])[0];
    assert_eq!((grown.size, grown.fresh), (512, true));
}

fn requests() -> impl Strategy<Value = Vec<ShadowRequest>> {
    prop::collection::vec((0u32..24, 1u32..2048, 0.0f32..10.0), 0..20).prop_map(|raw| {
        let mut seen = std::collections::HashSet::new();
        raw.into_iter()
            .filter(|(id, _, _)| seen.insert(*id))
            .map(|(id, size, priority)| request(id, size, priority))
            .collect()
    })
}

proptest! {
    #[test]
    fn slots_never_overlap_and_stay_inside(frames in prop::collection::vec(requests(), 1..8)) {
        let mut atlas = ShadowAtlas::new(2048, 64);
        for frame in &frames {
            let slots = atlas.update(frame).to_vec();
            prop_assert_eq!(slots.len(), frame.len());
            let given: Vec<_> = slots.iter().filter(|s| s.size > 0).collect();
            for (k, s) in given.iter().enumerate() {
                prop_assert!(s.size.is_power_of_two() && s.size >= 64);
                prop_assert!(s.x + s.size <= 2048 && s.y + s.size <= 2048);
                prop_assert_eq!(s.x % s.size + s.y % s.size, 0);
                for t in &given[k + 1..] {
                    prop_assert!(!overlap(s, t), "{:?} overlaps {:?}", s, t);
                }
            }
            for (s, r) in slots.iter().zip(frame) {
                prop_assert_eq!(s.id, r.id);
                let wish = r.size.max(1).next_power_of_two().clamp(64, 2048);
                prop_assert!(s.size <= wish * 2);
                prop_assert!(!s.fresh || s.size <= wish);
            }
        }
    }

    #[test]
    fn a_higher_priority_never_gets_less_for_the_same_wish(frames in prop::collection::vec(requests(), 1..8)) {
        let mut atlas = ShadowAtlas::new(2048, 64);
        for frame in &frames {
            let slots = atlas.update(frame).to_vec();
            for (a, ra) in slots.iter().zip(frame) {
                for (b, rb) in slots.iter().zip(frame) {
                    let same_wish = ra.size.next_power_of_two().clamp(64, 2048) == rb.size.next_power_of_two().clamp(64, 2048);
                    // A higher priority only goes short when no lower one holds more.
                    let wish = ra.size.max(1).next_power_of_two().clamp(64, 2048);
                    // Up to HOLD apart, a slot already held may win.
                    if same_wish && ra.priority > rb.priority * HOLD && a.size < wish {
                        prop_assert!(a.size >= b.size, "{:?} ({}) < {:?} ({})", a, ra.priority, b, rb.priority);
                    }
                }
            }
        }
    }

    #[test]
    fn no_space_is_ever_lost(frames in prop::collection::vec(requests(), 1..8)) {
        let mut atlas = ShadowAtlas::new(2048, 64);
        for frame in &frames {
            atlas.update(frame);
        }
        let whole = atlas.update(&[request(99, 2048, 100.0)])[0];
        prop_assert_eq!((whole.x, whole.y, whole.size), (0, 0, 2048));
    }

    #[test]
    fn every_light_gets_a_slot_while_they_fit_at_the_smallest_size(frames in prop::collection::vec(requests(), 1..8)) {
        // 20 requests at most, and a 512 atlas holds 64 slots of 64.
        let mut atlas = ShadowAtlas::new(512, 64);
        for frame in &frames {
            prop_assert!(atlas.update(frame).iter().all(|s| s.size > 0));
        }
    }

    #[test]
    fn every_slot_names_its_request(frames in prop::collection::vec(requests(), 1..8)) {
        let mut atlas = ShadowAtlas::new(512, 64);
        for frame in &frames {
            let slots = atlas.update(frame);
            prop_assert!(slots.iter().zip(frame).all(|(s, r)| s.id == r.id));
        }
    }

    #[test]
    fn repeating_a_frame_renders_nothing_new(frame in requests()) {
        let mut atlas = ShadowAtlas::new(2048, 64);
        let first = atlas.update(&frame).to_vec();
        let second = atlas.update(&frame).to_vec();
        for (a, b) in first.iter().zip(&second) {
            prop_assert!(!b.fresh);
            prop_assert_eq!((a.x, a.y, a.size), (b.x, b.y, b.size));
        }
    }
}
