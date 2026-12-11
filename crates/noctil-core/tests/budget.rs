use noctil_core::budget::{ResolutionBudget, SCALE_STEP};
use proptest::prelude::*;

const TARGET: f32 = 16.6;
const VSYNC: f32 = 1000.0 / 60.0;

/// Frame time of a GPU spending `fixed` ms plus `per_pixel` ms at full
/// resolution, shown on a 60 Hz display when `vsync`.
fn frame(fixed: f32, per_pixel: f32, scale: f32, vsync: bool) -> f32 {
    let cost = fixed + per_pixel * scale * scale;
    if vsync {
        (cost / VSYNC).ceil() * VSYNC
    } else {
        cost
    }
}

/// Runs `frames` frames and returns the scale and frame time of each.
fn run(
    budget: &mut ResolutionBudget,
    frames: usize,
    fixed: f32,
    per_pixel: f32,
    vsync: bool,
) -> Vec<(f32, f32)> {
    (0..frames)
        .map(|_| {
            let scale = budget.scale();
            let ms = frame(fixed, per_pixel, scale, vsync);
            budget.update(ms);
            (scale, ms)
        })
        .collect()
}

fn changes(trace: &[(f32, f32)]) -> usize {
    trace.windows(2).filter(|w| w[0].0 != w[1].0).count()
}

#[test]
fn frames_that_fit_keep_full_resolution() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    let trace = run(&mut budget, 2000, 2.0, 8.0, false);
    assert!(trace.iter().all(|&(scale, _)| scale == 1.0));
}

#[test]
fn a_single_spike_changes_nothing() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    for i in 0..600 {
        budget.update(if i == 300 { 80.0 } else { 10.0 });
        assert_eq!(budget.scale(), 1.0, "frame {i}");
    }
}

#[test]
fn a_sustained_overload_lowers_the_resolution_within_a_second() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    let trace = run(&mut budget, 60, 4.0, 26.0, false);
    assert!(trace.last().unwrap().0 < 1.0);
    let settled = run(&mut budget, 300, 4.0, 26.0, false);
    let over = settled.iter().filter(|&&(_, ms)| ms > TARGET * 1.1).count();
    assert!(over * 20 < settled.len(), "{over} frames over budget");
}

#[test]
fn a_vsync_capped_display_settles_without_oscillating() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 600, 4.0, 20.0, true);
    let trace = run(&mut budget, 3600, 4.0, 20.0, true);
    let over = trace.iter().filter(|&&(_, ms)| ms > TARGET * 1.1).count();
    assert!(changes(&trace) <= 10, "{} changes", changes(&trace));
    assert!(over * 20 < trace.len(), "{over} frames over budget");
}

#[test]
fn the_resolution_comes_back_when_the_load_drops() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 600, 4.0, 30.0, false);
    assert!(budget.scale() < 1.0);
    run(&mut budget, 1200, 2.0, 6.0, false);
    assert_eq!(budget.scale(), 1.0);
}

#[test]
fn the_resolution_comes_back_behind_vsync_too() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 600, 4.0, 30.0, true);
    assert!(budget.scale() < 1.0);
    run(&mut budget, 1800, 2.0, 6.0, true);
    assert_eq!(budget.scale(), 1.0);
}

#[test]
fn an_overload_beyond_reach_stops_at_the_minimum() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 600, 40.0, 20.0, false);
    assert_eq!(budget.scale(), 0.5);
}

/// Runs `frames` frames of a load that fits at full size behind vsync, with
/// one frame in `every` shown a display period late whatever its cost, as a
/// busy compositor does.
fn run_with_late_frames(budget: &mut ResolutionBudget, frames: usize, every: usize) {
    for i in 0..frames {
        let late = if i % every == 0 { VSYNC } else { 0.0 };
        let ms = frame(4.0, 8.0, budget.scale(), true) + late;
        budget.update(ms);
    }
}

#[test]
fn stray_late_frames_do_not_hold_the_resolution_down() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 240, 4.0, 60.0, true);
    assert_eq!(budget.scale(), 0.5);
    run_with_late_frames(&mut budget, 6000, 10);
    assert_eq!(budget.scale(), 1.0);
}

#[test]
fn many_late_frames_hold_the_resolution_down() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 240, 4.0, 60.0, true);
    run_with_late_frames(&mut budget, 6000, 4);
    assert_eq!(budget.scale(), 0.5);
}

fn change_points(trace: &[(f32, f32)]) -> Vec<(usize, f32)> {
    trace
        .windows(2)
        .enumerate()
        .filter(|(_, w)| w[0].0 != w[1].0)
        .map(|(i, w)| (i + 1, w[1].0))
        .collect()
}

#[test]
fn frames_just_inside_the_margin_are_not_overruns() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    for _ in 0..600 {
        budget.update(TARGET * 1.08);
    }
    assert_eq!(budget.scale(), 1.0);
}

#[test]
fn frames_right_at_the_margin_are_not_overruns() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    for _ in 0..600 {
        budget.update(TARGET * 1.1);
    }
    assert_eq!(budget.scale(), 1.0);
}

#[test]
fn a_climb_on_visible_headroom_lands_clear_of_the_margin() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 600, 0.0, 200.0, false);
    assert_eq!(budget.scale(), 0.5);
    let trace = run(&mut budget, 200, 0.0, 40.0, false);
    let (_, first) = change_points(&trace)[0];
    assert!(first > 0.5);
    let ms = frame(0.0, 40.0, first, false);
    assert!(ms <= TARGET / 1.1, "{ms} ms at {first}");
}

#[test]
fn an_overload_is_met_with_one_step_to_the_size_that_fits() {
    let mut budget = ResolutionBudget::new(TARGET, 0.25, 1.0);
    let trace = run(&mut budget, 40, 4.0, 40.0, false);
    let points = change_points(&trace);
    assert_eq!(points.len(), 1, "{points:?}");
    let scale = points[0].1;
    assert!(
        frame(4.0, 40.0, scale, false) <= TARGET * 1.1,
        "{scale} does not fit"
    );
    let bigger = scale + 2.0 * SCALE_STEP;
    assert!(
        frame(4.0, 40.0, bigger, false) > TARGET,
        "{scale} is far too small"
    );
}

#[test]
fn visible_headroom_is_taken_in_one_step() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 600, 40.0, 20.0, false);
    assert_eq!(budget.scale(), 0.5);
    let trace = run(&mut budget, 300, 1.0, 4.0, false);
    assert_eq!(change_points(&trace).len(), 1);
    assert_eq!(budget.scale(), 1.0);
}

#[test]
fn a_new_size_shows_for_a_while_before_the_next_change() {
    let mut budget = ResolutionBudget::new(TARGET, 0.0625, 1.0);
    let mut trace = Vec::new();
    for i in 0..400 {
        let scale = budget.scale();
        let ms = 2.0 + if i % 200 < 100 { 400.0 } else { 0.0 } * scale * scale;
        budget.update(ms);
        trace.push((scale, ms));
    }
    let points = change_points(&trace);
    assert!(points.len() >= 2, "{points:?}");
    for pair in points.windows(2) {
        assert!(pair[1].0 - pair[0].0 >= 10, "{points:?}");
    }
}

#[test]
fn a_probe_that_succeeds_ends_the_back_off() {
    // Behind vsync, the load first rejects probes so they back off. Once it
    // drops, each step up succeeds and the climb speeds up again.
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 3000, 4.0, 22.0, true);
    let start = budget.scale();
    let trace = run(&mut budget, 6000, 1.0, 14.0, true);
    let points = change_points(&trace);
    assert!(start < 0.875 && budget.scale() == 1.0, "{start} {points:?}");
    let gaps: Vec<usize> = points.windows(2).map(|p| p[1].0 - p[0].0).collect();
    assert!(gaps.windows(2).all(|g| g[1] <= g[0]), "{points:?}");
}

#[test]
fn irregular_frames_are_sized_by_their_average() {
    // Every other frame costs twice as much: a step sized from the last
    // frame alone would land too high or too low.
    let mut budget = ResolutionBudget::new(TARGET, 0.25, 1.0);
    let mut first = None;
    for i in 0..40 {
        let scale = budget.scale();
        let heavy = if i % 2 == 0 { 1.0 } else { 2.0 };
        budget.update(4.0 + 24.0 * heavy * scale * scale);
        if budget.scale() != scale && first.is_none() {
            first = Some(budget.scale());
        }
    }
    let scale = first.expect("no change");
    let mean = |s: f32| 4.0 + 36.0 * s * s;
    assert!(mean(scale) <= TARGET * 1.1, "{scale} does not fit");
    assert!(
        mean(scale + 2.0 * SCALE_STEP) > TARGET,
        "{scale} is far too small"
    );
}

#[test]
fn a_sudden_overload_after_calm_acts_at_once() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    run(&mut budget, 600, 2.0, 8.0, false);
    let trace = run(&mut budget, 12, 4.0, 15.5, false);
    assert!(budget.scale() < 1.0, "{trace:?}");
}

#[test]
fn some_headroom_is_taken_up_to_the_largest_size_that_fits() {
    let mut budget = ResolutionBudget::new(TARGET, 0.25, 1.0);
    run(&mut budget, 300, 4.0, 60.0, false);
    let trace = run(&mut budget, 600, 4.0, 18.0, false);
    let over = trace.iter().filter(|&&(_, ms)| ms > TARGET * 1.1).count();
    let scale = budget.scale();
    assert!(over * 20 < trace.len(), "{over} frames over budget");
    assert!(frame(4.0, 18.0, scale, false) <= TARGET * 1.1, "{scale}");
    assert!(
        frame(4.0, 18.0, scale + SCALE_STEP, false) > TARGET * 1.1,
        "{scale}"
    );
}

#[test]
fn half_the_frames_over_budget_lowers_the_resolution_though_the_mean_fits() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    for i in 0..60 {
        budget.update(if i % 2 == 0 { TARGET * 1.2 } else { 10.0 });
    }
    assert!(budget.scale() < 1.0);
}

proptest! {
    #[test]
    fn invalid_frame_times_are_ignored(
        frames in prop::collection::vec(1.0f32..80.0, 1..600),
        noise in prop::collection::vec(prop::sample::select(vec![f32::NAN, f32::INFINITY, 0.0, -5.0]), 1..600),
    ) {
        let mut clean = ResolutionBudget::new(TARGET, 0.5, 1.0);
        let mut noisy = ResolutionBudget::new(TARGET, 0.5, 1.0);
        for (i, &ms) in frames.iter().enumerate() {
            if let Some(&bad) = noise.get(i) {
                prop_assert_eq!(noisy.update(bad), clean.scale());
            }
            prop_assert_eq!(noisy.update(ms), clean.update(ms));
        }
    }

    #[test]
    fn the_scale_stays_on_the_grid_within_the_limits(
        frames in prop::collection::vec(0.5f32..120.0, 1..2000),
        min_steps in 4u32..12,
    ) {
        let min = min_steps as f32 * SCALE_STEP;
        let mut budget = ResolutionBudget::new(TARGET, min, 1.0);
        for ms in frames {
            let scale = budget.update(ms);
            prop_assert!(scale >= min && scale <= 1.0, "{scale}");
            let steps = scale / SCALE_STEP;
            prop_assert!((steps - steps.round()).abs() < 1e-4, "{scale} off the grid");
        }
    }
    /// Quality goes down only at the lowest scale, never past its steps,
    /// and the scale climbs only at full quality.
    #[test]
    fn quality_steps_stay_at_the_foot_of_the_ladder(
        frames in prop::collection::vec(0.5f32..120.0, 1..3000),
        steps in 0u32..4,
    ) {
        let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
        budget.set_quality_steps(steps);
        for ms in frames {
            budget.update(ms);
            prop_assert!(budget.quality_step() <= steps);
            if budget.quality_step() > 0 {
                prop_assert_eq!(budget.scale(), 0.5);
            }
        }
    }
}

/// Runs frames whose fixed cost drops by `saving` ms for each quality step
/// down, and returns the scale and step of each.
fn run_steps(
    budget: &mut ResolutionBudget,
    frames: usize,
    fixed: f32,
    saving: f32,
    per_pixel: f32,
    vsync: bool,
) -> Vec<(f32, u32)> {
    (0..frames)
        .map(|_| {
            let (scale, step) = (budget.scale(), budget.quality_step());
            budget.update(frame(fixed - saving * step as f32, per_pixel, scale, vsync));
            (scale, step)
        })
        .collect()
}

#[test]
fn without_quality_steps_the_quality_never_changes() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    let trace = run_steps(&mut budget, 3000, 30.0, 10.0, 8.0, false);
    assert!(trace.iter().all(|&(_, step)| step == 0));
}

#[test]
fn quality_steps_down_only_once_the_resolution_is_at_its_minimum() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    budget.set_quality_steps(2);
    let trace = run_steps(&mut budget, 3000, 20.0, 6.0, 8.0, false);
    let first = trace
        .iter()
        .position(|&(_, step)| step > 0)
        .expect("a step down");
    assert_eq!(trace[first].0, 0.5);
    // 20 - 6 + 8·0.25 = 16 fits: one step is enough.
    assert_eq!(trace.last().unwrap().1, 1);
}

#[test]
fn quality_steps_down_no_further_than_allowed() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    budget.set_quality_steps(2);
    let trace = run_steps(&mut budget, 3000, 60.0, 5.0, 8.0, false);
    assert!(trace.iter().all(|&(_, step)| step <= 2));
    assert_eq!(trace.last().unwrap().1, 2);
}

#[test]
fn quality_comes_back_before_the_resolution() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    budget.set_quality_steps(2);
    run_steps(&mut budget, 3000, 60.0, 5.0, 8.0, false);
    assert_eq!(budget.quality_step(), 2);
    // The load goes away.
    let trace = run_steps(&mut budget, 3000, 3.0, 0.5, 8.0, false);
    let back = trace
        .iter()
        .position(|&(_, step)| step == 0)
        .expect("quality back");
    assert!(trace[..back].iter().all(|&(scale, _)| scale == 0.5));
    assert_eq!(*trace.last().unwrap(), (1.0, 0));
}

#[test]
fn a_quality_step_up_that_overruns_is_undone_and_tried_later() {
    let mut budget = ResolutionBudget::new(TARGET, 0.5, 1.0);
    budget.set_quality_steps(1);
    // Fits at the lower quality only, behind vsync: no headroom in view.
    let trace = run_steps(&mut budget, 6000, 19.0, 6.0, 4.0, true);
    let ups = trace.windows(2).filter(|w| w[1].1 < w[0].1).count();
    assert!(trace.last().unwrap().1 == 1);
    // Probes back off: a handful of tries in 100 s, not one a second.
    assert!((1..=8).contains(&ups), "{ups} tries");
}
