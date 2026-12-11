//! Render resolution that keeps the frame time within a budget.
//!
//! The controller only sees frame times, which may come from the CPU (the
//! interval between frames) when GPU timestamps are not available. Behind
//! vsync those intervals hide any headroom: a frame that fits shows the
//! display period whatever its cost. So the resolution goes down on a
//! sustained overrun, sized from the measured time, and goes up by probing:
//! after a calm period, which stray late frames shorten but do not end, it
//! tries one step more. A probe that overruns is undone and the next one
//! waits twice as long, until one succeeds. With real headroom in view (no
//! vsync, or a faster display) it climbs straight to the size that fits.
//!
//! Scales sit on a grid of `SCALE_STEP`, so render targets are resized only
//! on real changes.
//!
//! With quality steps allowed, the controller goes on below the lowest
//! scale: an overrun there takes the quality one step down, and headroom
//! brings the quality back, by the same probes, before the scale climbs.
//! Resolution and quality form one ladder, quality steps at its foot.

/// Scales are multiples of this.
pub const SCALE_STEP: f32 = 1.0 / 16.0;

/// A frame counts as over budget past this share of the target.
const OVER: f32 = 1.1;
/// Net over-budget frames (each counts 2, each other frame takes 1 off) that
/// lower the resolution: about six in a row, never one spike.
const OVERRUN: u32 = 12;
/// Frames after a change before another one, so the new size shows.
const COOLDOWN: u32 = 30;
/// Calm frames an over-budget frame takes back. A compositor shows a frame
/// late now and then whatever it cost: the calm before a probe up still
/// builds while fewer than one frame in `LATE_COST + 1` is late.
const LATE_COST: u32 = 6;
/// Calm frames before the first probe up, and the most a probe waits.
const PROBE_WAIT: u32 = 90;
const PROBE_WAIT_MAX: u32 = 3600;
/// A probe that lasts this long without an overrun has succeeded.
const PROBE_WINDOW: u32 = 120;
/// Frames averaged to size a step. It spans the frames that reveal an
/// overrun.
const WINDOW: usize = 8;

pub struct ResolutionBudget {
    target_ms: f32,
    min: f32,
    max: f32,
    scale: f32,
    /// Latest frame times since the last change, oldest overwritten first.
    recent: [f32; WINDOW],
    frames: usize,
    over: u32,
    calm: u32,
    cooldown: u32,
    probe_wait: u32,
    /// Steps the quality may go down, and how many it is down.
    steps: u32,
    step: u32,
    /// What the last probe up changed, as it was before, and frames since,
    /// while on trial.
    probing: Option<(Before, u32)>,
}

#[derive(Clone, Copy)]
enum Before {
    Scale(f32),
    Step(u32),
}

impl ResolutionBudget {
    /// `min` and `max` are rounded onto the grid. The budget starts at `max`.
    pub fn new(target_ms: f32, min: f32, max: f32) -> Self {
        assert!(target_ms > 0.0 && min > 0.0 && min <= max);
        let max = grid(max).max(SCALE_STEP);
        let min = grid(min).clamp(SCALE_STEP, max);
        Self {
            target_ms,
            min,
            max,
            scale: max,
            recent: [0.0; WINDOW],
            frames: 0,
            over: 0,
            calm: 0,
            cooldown: 0,
            probe_wait: PROBE_WAIT,
            steps: 0,
            step: 0,
            probing: None,
        }
    }

    /// Lets the quality go down by up to `steps` once the scale is at its
    /// minimum. Lowering it takes the quality up to the new limit.
    pub fn set_quality_steps(&mut self, steps: u32) {
        self.steps = steps;
        self.step = self.step.min(steps);
    }

    /// Steps the quality is down, 0 at full quality.
    pub fn quality_step(&self) -> u32 {
        self.step
    }

    pub fn scale(&self) -> f32 {
        self.scale
    }

    /// Takes the time of the frame just rendered and returns the scale for
    /// the next one.
    pub fn update(&mut self, frame_ms: f32) -> f32 {
        if !frame_ms.is_finite() || frame_ms <= 0.0 {
            return self.scale;
        }
        self.recent[self.frames % WINDOW] = frame_ms;
        self.frames += 1;
        let kept = &self.recent[..self.frames.min(WINDOW)];
        let average = kept.iter().sum::<f32>() / kept.len() as f32;

        if frame_ms > self.target_ms * OVER {
            self.over += 2;
            self.calm = self.calm.saturating_sub(LATE_COST);
        } else {
            self.over = self.over.saturating_sub(1);
            self.calm += 1;
        }
        if let Some((_, frames)) = self.probing.as_mut() {
            *frames += 1;
            if *frames >= PROBE_WINDOW {
                self.probing = None;
                self.probe_wait = PROBE_WAIT;
            }
        }
        // A probe that overruns goes back at once to the scale that fitted.
        // A proportional step would read the time a vsync-quantised frame
        // shows and drop far too low.
        if self.over >= OVERRUN
            && let Some((before, _)) = self.probing.take()
        {
            self.probe_wait = (self.probe_wait * 2).min(PROBE_WAIT_MAX);
            match before {
                Before::Scale(scale) => self.set(scale),
                Before::Step(step) => {
                    self.step = step;
                    self.set(self.scale);
                }
            }
            return self.scale;
        }
        if self.cooldown > 0 {
            self.cooldown -= 1;
            return self.scale;
        }

        if self.over >= OVERRUN {
            if self.scale > self.min {
                // Cost grows with the pixels, the square of the scale.
                let fit = self.scale * (self.target_ms / average).sqrt();
                self.set(grid(fit).min(self.scale - SCALE_STEP));
            } else {
                // At the foot of the ladder the counters still start over,
                // so headroom shows as soon as the load drops.
                self.step = (self.step + 1).min(self.steps);
                self.set(self.scale);
            }
        } else if self.calm >= self.probe_wait && self.step > 0 {
            let before = self.step;
            self.step -= 1;
            self.set(self.scale);
            self.probing = Some((Before::Step(before), 0));
        } else if self.calm >= self.probe_wait && self.scale < self.max {
            let fit = self.scale * (self.target_ms / OVER / average).sqrt();
            let before = self.scale;
            self.set(grid(fit).max(self.scale + SCALE_STEP));
            self.probing = Some((Before::Scale(before), 0));
        }
        self.scale
    }

    fn set(&mut self, scale: f32) {
        self.scale = scale.clamp(self.min, self.max);
        self.frames = 0;
        self.over = 0;
        self.calm = 0;
        self.cooldown = COOLDOWN;
    }
}

/// Largest grid scale not above `scale`.
fn grid(scale: f32) -> f32 {
    (scale / SCALE_STEP + 1e-4).floor() * SCALE_STEP
}
