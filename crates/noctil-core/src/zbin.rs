//! Depth sorting, the light limit and z-binning of a frame's lights.

use crate::{
    FLOATS_PER_LIGHT, Sphere, bounding_sphere, importance, transform_dir, transform_point,
};

/// How much more important than a light kept the frame before another must
/// be to take its place under the limit: lights near the margin do not
/// flicker in and out as the camera moves.
const KEEP: f32 = 1.5;

/// Bin with no light: `min > max`, so a range walk over it does nothing.
pub const EMPTY_BIN: [u32; 2] = [u32::MAX, 0];

/// Sorts lights by nearest view depth and records, for each of `bin_count`
/// uniform depth bins between near and far, the first and last sorted light
/// that reaches it. Buffers are reused between frames and only grow.
pub struct ZBinner {
    bins: Vec<[u32; 2]>,
    near: f32,
    far: f32,
    /// `[nearest, farthest]` depth of every input light, by input index.
    unsorted_ranges: Vec<[f32; 2]>,
    /// Bounding sphere of every input light, by input index.
    unsorted_spheres: Vec<Sphere>,
    ranges: Vec<[f32; 2]>,
    order: Vec<u32>,
    /// Sort key of each light kept: `depth_key` of its nearest depth in the
    /// high 32 bits, its input index in the low ones.
    keys: Vec<u64>,
    view_lights: Vec<f32>,
    spheres: Vec<[f32; 4]>,
    candidates: usize,
    limit: usize,
    /// Importance of each input light, filled only when over the limit.
    importance: Vec<f32>,
    /// Input lights kept under the limit at the last update.
    was_kept: Vec<bool>,
    fade_frames: u8,
    weights: Vec<u8>,
    previous: Vec<u8>,
}

impl ZBinner {
    pub fn new(bin_count: usize) -> Self {
        assert!(bin_count > 0, "ZBinner needs at least one bin");
        Self {
            bins: vec![EMPTY_BIN; bin_count],
            near: 0.0,
            far: 1.0,
            unsorted_ranges: Vec::new(),
            unsorted_spheres: Vec::new(),
            ranges: Vec::new(),
            order: Vec::new(),
            keys: Vec::new(),
            view_lights: Vec::new(),
            spheres: Vec::new(),
            candidates: 0,
            limit: usize::MAX,
            importance: Vec::new(),
            was_kept: Vec::new(),
            fade_frames: 0,
            weights: Vec::new(),
            previous: Vec::new(),
        }
    }

    /// Keeps at most `limit` lights, the most important: brightest for the
    /// share of the view their reach covers (see `importance`). A light kept
    /// at the last update stays until another is `KEEP` times as important,
    /// so input indices should stay with their lights from frame to frame.
    pub fn set_limit(&mut self, limit: usize) {
        self.limit = limit;
    }

    /// Fade changes of selection over this many updates, by input index.
    /// Zero or one cuts immediately. Outgoing lights can temporarily exceed the limit.
    pub fn set_fade_frames(&mut self, frames: u8) {
        if self.fade_frames != frames {
            self.weights.clear();
            self.fade_frames = frames;
        }
    }

    /// Sorts and bins every light.
    pub fn update(&mut self, lights: &[f32], view: &[f32; 16], near: f32, far: f32) {
        self.sort(lights, view, None, near, far);
    }

    /// Sorts and bins the lights whose bounding sphere reaches the view
    /// frustum of the perspective projection `proj` between `near` and
    /// `far`, and that give some light: one switched off, its colour black,
    /// is left out like those out of view. Finite spot lights also have
    /// to reach the screen with their cone before taking a budget slot.
    pub fn update_visible(
        &mut self,
        lights: &[f32],
        view: &[f32; 16],
        proj: &[f32; 16],
        near: f32,
        far: f32,
    ) {
        self.sort(lights, view, Some(proj), near, far);
    }

    fn sort(
        &mut self,
        lights: &[f32],
        view: &[f32; 16],
        proj: Option<&[f32; 16]>,
        near: f32,
        far: f32,
    ) {
        debug_assert_eq!(lights.len() % FLOATS_PER_LIGHT, 0);
        self.near = near;
        self.far = far;

        self.unsorted_ranges.clear();
        self.unsorted_spheres.clear();
        self.order.clear();
        let frustum = proj.map(|proj| (proj, Frustum::new(proj, near, far)));
        for (i, light) in lights.as_chunks::<FLOATS_PER_LIGHT>().0.iter().enumerate() {
            let s = bounding_sphere(light);
            let center = transform_point(view, s.center);
            let depth = -center[2];
            self.unsorted_ranges
                .push([depth - s.radius, depth + s.radius]);
            let lit = light[4] != 0.0 || light[5] != 0.0 || light[6] != 0.0;
            if frustum.as_ref().is_none_or(|(proj, f)| {
                lit && f.reaches(center, s.radius) && crate::tiles::cone_in_view(light, view, proj)
            }) {
                self.order.push(i as u32);
            }
            self.unsorted_spheres.push(s);
        }
        self.candidates = self.order.len();
        if self.candidates > self.limit {
            self.keep_most_important(lights, view);
        } else {
            self.was_kept.clear();
        }
        if self.fade_frames > 1 {
            self.fade(lights.len() / FLOATS_PER_LIGHT);
        } else {
            self.order.truncate(self.limit);
        }
        // Depth and index packed in one integer sort in registers, where
        // indices sorted by depth would read each depth through its index.
        let unsorted = &self.unsorted_ranges;
        self.keys.clear();
        self.keys.extend(
            self.order
                .iter()
                .map(|&i| u64::from(depth_key(unsorted[i as usize][0])) << 32 | u64::from(i)),
        );
        self.keys.sort_unstable();
        self.order.clear();
        self.order.extend(self.keys.iter().map(|&key| key as u32));

        self.gather(lights, view);
        self.fill_bins();
    }

    // Rank at full intensity. Only the gathered RGB fades, so fading out
    // never feeds back into the next selection or changes a light's bounds.
    fn fade(&mut self, count: usize) {
        std::mem::swap(&mut self.previous, &mut self.weights);
        self.weights.clear();
        self.weights.resize(count, 0);
        let reset = self.previous.len() != count;
        let mut rank = 0;
        self.order.retain(|&index| {
            let i = index as usize;
            let selected = rank < self.limit;
            rank += 1;
            let weight = if reset {
                if selected { self.fade_frames } else { 0 }
            } else if selected {
                self.previous[i].saturating_add(1).min(self.fade_frames)
            } else {
                self.previous[i].saturating_sub(1)
            };
            self.weights[i] = weight;
            weight > 0
        });
    }

    /// Writes the per-light outputs in sorted order.
    fn gather(&mut self, lights: &[f32], view: &[f32; 16]) {
        self.ranges.clear();
        self.view_lights.clear();
        self.spheres.clear();
        for &i in &self.order {
            let i = i as usize;
            let light = &lights[i * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT];
            self.ranges.push(self.unsorted_ranges[i]);

            let base = self.view_lights.len();
            self.view_lights.extend_from_slice(light);
            let moved = &mut self.view_lights[base..];
            if self.fade_frames > 1 {
                let weight = f32::from(self.weights[i]) / f32::from(self.fade_frames);
                for channel in &mut moved[4..7] {
                    *channel *= weight;
                }
            }
            let pos = transform_point(view, [light[0], light[1], light[2]]);
            let spot = transform_dir(view, [light[8], light[9], light[10]]);
            let tube = transform_dir(view, [light[12], light[13], light[14]]);
            moved[0..3].copy_from_slice(&pos);
            moved[8..11].copy_from_slice(&spot);
            moved[12..15].copy_from_slice(&tube);

            let s = &self.unsorted_spheres[i];
            // GPUs may assume finite floats: unbounded becomes f32::MAX.
            let [x, y, z] = s.center;
            self.spheres.push([x, y, z, s.radius.min(f32::MAX)]);
        }
    }

    fn fill_bins(&mut self) {
        let (near, far) = (self.near, self.far);
        let bin_count = self.bins.len();
        self.bins.fill(EMPTY_BIN);
        for (k, &[lo, hi]) in self.ranges.iter().enumerate() {
            let (lo, hi) = (lo.max(near), hi.min(far));
            if lo > hi {
                continue;
            }
            for bin in &mut self.bins
                [bin_index(lo, near, far, bin_count)..=bin_index(hi, near, far, bin_count)]
            {
                bin[0] = bin[0].min(k as u32);
                bin[1] = bin[1].max(k as u32);
            }
        }
    }

    /// Moves the `limit` most important lights to the front, a light kept
    /// at the last update weighing `KEEP` times its importance.
    fn keep_most_important(&mut self, lights: &[f32], view: &[f32; 16]) {
        let count = lights.len() / FLOATS_PER_LIGHT;
        self.importance.clear();
        self.importance.resize(count, 0.0);
        self.was_kept.resize(count, false);
        for &i in &self.order {
            let i = i as usize;
            let light = &lights[i * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT];
            let held = if self.was_kept[i] { KEEP } else { 1.0 };
            self.importance[i] = importance(light, view) * held;
        }
        let importance = &self.importance;
        let limit = self.limit;
        if limit > 0 {
            self.order.select_nth_unstable_by(limit - 1, |&a, &b| {
                importance[b as usize].total_cmp(&importance[a as usize])
            });
        }
        self.was_kept.fill(false);
        for &i in &self.order[..limit] {
            self.was_kept[i as usize] = true;
        }
    }

    /// Lights that passed culling, before the budget and fades.
    pub fn candidates(&self) -> usize {
        self.candidates
    }

    pub fn bins(&self) -> &[[u32; 2]] {
        &self.bins
    }

    /// Sorted lights with position, spot axis and tube in camera space, so
    /// the shader does not transform them for every pixel.
    pub fn view_lights(&self) -> &[f32] {
        &self.view_lights
    }

    /// World-space bounding sphere `[x, y, z, radius]` of each sorted light.
    /// Unbounded lights have radius `f32::MAX`.
    pub fn spheres(&self) -> &[[f32; 4]] {
        &self.spheres
    }

    /// Input index of each sorted light.
    pub fn order(&self) -> &[u32] {
        &self.order
    }

    /// `[nearest, farthest]` view depth of each sorted light.
    pub fn depth_ranges(&self) -> &[[f32; 2]] {
        &self.ranges
    }

    /// Bin of a view depth, with the formula the shader uses.
    pub fn bin_of(&self, depth: f32) -> usize {
        bin_index(depth, self.near, self.far, self.bins.len())
    }
}

/// The view frustum of a perspective projection: the depths from `near`
/// to `far` inside the four side planes, which pass through the eye. Each
/// plane is `[a, b, |(a, b)|]` with `a·x + b·z` (y for the top and bottom)
/// its signed distance times that length, taken once for every light.
/// Gives `sphere_touches_tile` over the whole screen as one tile.
struct Frustum {
    near: f32,
    far: f32,
    sides: [[f32; 3]; 2],
    ends: [[f32; 3]; 2],
}

impl Frustum {
    fn new(proj: &[f32; 16], near: f32, far: f32) -> Self {
        let plane = |a: f32, b: f32| [a, b, (a * a + b * b).sqrt()];
        Self {
            near,
            far,
            sides: [
                plane(proj[0], proj[8] - 1.0),
                plane(-proj[0], -(proj[8] + 1.0)),
            ],
            ends: [
                plane(proj[5], proj[9] - 1.0),
                plane(-proj[5], -(proj[9] + 1.0)),
            ],
        }
    }

    /// Whether a sphere, its centre in view space, reaches the frustum.
    fn reaches(&self, [x, y, z]: [f32; 3], radius: f32) -> bool {
        if radius.is_infinite() {
            return true;
        }
        let depth = -z;
        if depth + radius < self.near || depth - radius > self.far || z - radius >= 0.0 {
            return false;
        }
        let inside = |[a, b, len]: [f32; 3], v: f32| a * v + b * z >= -radius * len;
        self.sides.iter().all(|&p| inside(p, x)) && self.ends.iter().all(|&p| inside(p, y))
    }
}

/// A depth as bits that order as `f32::total_cmp` orders depths.
fn depth_key(depth: f32) -> u32 {
    let bits = depth.to_bits();
    if bits >> 31 == 1 {
        !bits
    } else {
        bits | 1 << 31
    }
}

fn bin_index(depth: f32, near: f32, far: f32, bin_count: usize) -> usize {
    let t = (depth - near) / (far - near) * bin_count as f32;
    (t.max(0.0) as usize).min(bin_count - 1)
}
