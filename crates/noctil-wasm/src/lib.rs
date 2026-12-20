//! WebAssembly face of noctil-core.
//!
//! Data never crosses the boundary by copy: JavaScript asks for a pointer,
//! wraps the WASM memory at that pointer in a typed array, writes the packed
//! lights there, calls `update`, and wraps the outputs the same way before
//! handing them to `GPUQueue.writeBuffer`. Every module shares one memory,
//! and a call that grows any buffer (`lightsPtr`, `update`, `tileMasks`,
//! `requestsPtr`, ShadowSlots `update`) may move it all: a view taken
//! before such a call is empty after it. JavaScript copies out what it needs
//! from one call before the next, and rebuilds its views every frame.
//!
//! The constructors and `tileMasks` check their arguments here: a wrong one
//! throws an `Error`, where a panic would leave the object unusable.

use noctil_core::shadow_atlas::{ShadowAtlas, ShadowRequest};
use noctil_core::{FLOATS_PER_LIGHT, TileGrid, ZBinner, budget, light_masks};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct LightCuller {
    zbinner: ZBinner,
    input: Vec<f32>,
    view: [f32; 16],
    proj: [f32; 16],
    masks: Vec<u32>,
}

#[wasm_bindgen]
impl LightCuller {
    #[wasm_bindgen(constructor)]
    pub fn new(bin_count: usize) -> Result<LightCuller, JsError> {
        if bin_count == 0 {
            return Err(JsError::new("LightCuller needs at least one bin"));
        }
        Ok(LightCuller {
            zbinner: ZBinner::new(bin_count),
            input: Vec::new(),
            view: [0.0; 16],
            proj: [0.0; 16],
            masks: Vec::new(),
        })
    }

    #[wasm_bindgen(js_name = floatsPerLight)]
    pub fn floats_per_light() -> usize {
        FLOATS_PER_LIGHT
    }

    /// Room for `count` packed lights. Write them at the returned pointer.
    #[wasm_bindgen(js_name = lightsPtr)]
    pub fn lights_ptr(&mut self, count: usize) -> *mut f32 {
        self.input.resize(count * FLOATS_PER_LIGHT, 0.0);
        self.input.as_mut_ptr()
    }

    /// Where to write the 16 floats of the column-major view matrix.
    #[wasm_bindgen(js_name = viewPtr)]
    pub fn view_ptr(&mut self) -> *mut f32 {
        self.view.as_mut_ptr()
    }

    /// Where to write the 16 floats of the column-major projection matrix,
    /// read by `update` with `visible_only` and by `tileMasks`.
    #[wasm_bindgen(js_name = projPtr)]
    pub fn proj_ptr(&mut self) -> *mut f32 {
        self.proj.as_mut_ptr()
    }

    /// Keeps at most `limit` lights, the most important (`ZBinner::set_limit`).
    #[wasm_bindgen(js_name = setLimit)]
    pub fn set_limit(&mut self, limit: usize) {
        self.zbinner.set_limit(limit);
    }

    /// Fade changes of the selected lights over successive updates.
    #[wasm_bindgen(js_name = setFadeFrames)]
    pub fn set_fade_frames(&mut self, frames: u8) {
        self.zbinner.set_fade_frames(frames);
    }

    /// With `visible_only` the lights out of the view frustum are left out
    /// of every result, and the projection must be a perspective one.
    pub fn update(&mut self, near: f32, far: f32, visible_only: bool) {
        if visible_only {
            self.zbinner
                .update_visible(&self.input, &self.view, &self.proj, near, far);
        } else {
            self.zbinner.update(&self.input, &self.view, near, far);
        }
    }

    /// Sorted lights with position, spot axis and tube in camera space.
    #[wasm_bindgen(js_name = viewLightsPtr)]
    pub fn view_lights_ptr(&self) -> *const f32 {
        self.zbinner.view_lights().as_ptr()
    }

    /// World bounding sphere `[x, y, z, radius]` of each sorted light.
    #[wasm_bindgen(js_name = spheresPtr)]
    pub fn spheres_ptr(&self) -> *const f32 {
        self.zbinner.spheres().as_ptr().cast()
    }

    /// `[min, max]` sorted-light index per depth bin, as pairs of u32.
    #[wasm_bindgen(js_name = binsPtr)]
    pub fn bins_ptr(&self) -> *const u32 {
        self.zbinner.bins().as_ptr().cast()
    }

    #[wasm_bindgen(js_name = binCount)]
    pub fn bin_count(&self) -> usize {
        self.zbinner.bins().len()
    }

    /// Input index of each sorted light.
    #[wasm_bindgen(js_name = orderPtr)]
    pub fn order_ptr(&self) -> *const u32 {
        self.zbinner.order().as_ptr()
    }

    /// Lights that passed culling, before the budget and fades.
    #[wasm_bindgen(js_name = candidateCount)]
    pub fn candidate_count(&self) -> usize {
        self.zbinner.candidates()
    }

    /// Count unbounded inputs after cutoff only when diagnostics are enabled.
    #[wasm_bindgen(js_name = unboundedCount)]
    pub fn unbounded_count(&self) -> usize {
        self.input
            .as_chunks::<FLOATS_PER_LIGHT>()
            .0
            .iter()
            .filter(|light| light[3] <= 0.0)
            .count()
    }

    /// Lights in the results of the last `update`.
    #[wasm_bindgen(js_name = lightCount)]
    pub fn light_count(&self) -> usize {
        self.zbinner.order().len()
    }

    /// Tile masks of the sorted lights over a `width` × `height` frame in
    /// tiles of `tile` pixels (`light_masks`), for the view and projection
    /// of the last `update`: `ceil(lights / 32)` u32 per tile, in row order.
    #[wasm_bindgen(js_name = tileMasks)]
    pub fn tile_masks(
        &mut self,
        width: u32,
        height: u32,
        tile: u32,
    ) -> Result<*const u32, JsError> {
        if tile == 0 {
            return Err(JsError::new("tileMasks needs a tile of at least one pixel"));
        }
        let grid = TileGrid {
            width,
            height,
            tile,
        };
        light_masks(
            self.zbinner.spheres(),
            self.zbinner.view_lights(),
            &self.view,
            &self.proj,
            &grid,
            &mut self.masks,
        );
        Ok(self.masks.as_ptr())
    }
}

/// Shadow atlas slots. JavaScript writes the requests at `requestsPtr` as
/// `[id, size, priority]` triples (priority as f32 bits), calls `update`, and
/// reads one `[id, x, y, size, fresh]` quintuple per request at `slotsPtr`.
#[wasm_bindgen]
pub struct ShadowSlots {
    atlas: ShadowAtlas,
    input: Vec<u32>,
    requests: Vec<ShadowRequest>,
    output: Vec<u32>,
}

#[wasm_bindgen]
impl ShadowSlots {
    #[wasm_bindgen(constructor)]
    pub fn new(size: u32, min_slot: u32) -> Result<ShadowSlots, JsError> {
        if !size.is_power_of_two() || !min_slot.is_power_of_two() {
            return Err(JsError::new(
                "ShadowSlots sizes must each be a power of two",
            ));
        }
        if min_slot > size {
            return Err(JsError::new("ShadowSlots slot is larger than the atlas"));
        }
        Ok(ShadowSlots {
            atlas: ShadowAtlas::new(size, min_slot),
            input: Vec::new(),
            requests: Vec::new(),
            output: Vec::new(),
        })
    }

    #[wasm_bindgen(js_name = requestsPtr)]
    pub fn requests_ptr(&mut self, count: usize) -> *mut u32 {
        self.input.resize(count * 3, 0);
        self.input.as_mut_ptr()
    }

    fn read_requests(&mut self) {
        self.requests.clear();
        self.requests
            .extend(self.input.as_chunks::<3>().0.iter().map(|r| ShadowRequest {
                id: r[0],
                size: r[1],
                priority: f32::from_bits(r[2]),
            }));
    }

    /// Preview allocation pressure without evicting any resident shadows.
    #[wasm_bindgen(js_name = targetSizes)]
    pub fn target_sizes(&mut self) -> *const u32 {
        self.read_requests();
        self.output = self.atlas.target_sizes(&self.requests);
        self.output.as_ptr()
    }

    pub fn update(&mut self) {
        self.read_requests();
        self.output.clear();
        for s in self.atlas.update(&self.requests) {
            self.output.extend([s.id, s.x, s.y, s.size, s.fresh as u32]);
        }
    }

    pub fn holds(&self, id: u32) -> bool {
        self.atlas.holds(id)
    }

    #[wasm_bindgen(js_name = slotsPtr)]
    pub fn slots_ptr(&self) -> *const u32 {
        self.output.as_ptr()
    }
}

/// Render scale that keeps frame times within a budget, as
/// `noctil_core::budget` describes.
#[wasm_bindgen]
pub struct ResolutionBudget {
    inner: budget::ResolutionBudget,
}

#[wasm_bindgen]
impl ResolutionBudget {
    #[wasm_bindgen(constructor)]
    pub fn new(
        target_ms: f32,
        min_scale: f32,
        max_scale: f32,
    ) -> Result<ResolutionBudget, JsError> {
        if target_ms.is_nan() || target_ms <= 0.0 {
            return Err(JsError::new("ResolutionBudget needs a target above 0 ms"));
        }
        if !(min_scale > 0.0 && min_scale <= max_scale) {
            return Err(JsError::new(
                "ResolutionBudget needs scales with 0 < minScale <= maxScale",
            ));
        }
        Ok(ResolutionBudget {
            inner: budget::ResolutionBudget::new(target_ms, min_scale, max_scale),
        })
    }

    pub fn update(&mut self, frame_ms: f32) -> f32 {
        self.inner.update(frame_ms)
    }

    pub fn scale(&self) -> f32 {
        self.inner.scale()
    }

    #[wasm_bindgen(js_name = setQualitySteps)]
    pub fn set_quality_steps(&mut self, steps: u32) {
        self.inner.set_quality_steps(steps);
    }

    #[wasm_bindgen(js_name = qualityStep)]
    pub fn quality_step(&self) -> u32 {
        self.inner.quality_step()
    }
}
