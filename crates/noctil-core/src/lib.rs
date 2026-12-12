//! CPU side of noctil light culling: bounding spheres of lights, view-depth
//! ranges, sorting by depth and z-binning.
//!
//! Lights come packed as `FLOATS_PER_LIGHT` floats each, the layout written
//! by `packLights` in `@noctil/three`:
//! `[pos.xyz, distance, color.rgb, decay, spot.xyz, spot.w, tube.xyz, tube.w]`,
//! where `spot.xyz` points from the target to the light scaled by
//! `1 / (penumbraCos - coneCos)` and `spot.w = coneCos * scale`. Point lights
//! store `spot = (0, 0, 0, -1)`. A tube light is a point light whose light
//! comes from the segment `pos ± tube.xyz`. Point and spot lights store a
//! zero tube vector. With edge fading, a shortened point or spot stores
//! minus the new range divided by the original range in `tube.w`.
//!
//! A rect light has a decay of -1, its back normal and 0 in place of the
//! spot term, half its width in `tube.xyz` and height over width in the last
//! float. An IES spot light has its back and -1 in place of the spot term,
//! and its profile layer plus one in the last float.
//!
//! A distance of 0 means unbounded range.
//!
//! Matrices are column-major `[f32; 16]`, as Three.js stores them.

pub mod budget;
pub mod shadow_atlas;

mod light;
mod tiles;
mod zbin;

pub use light::{Sphere, bounding_sphere, importance, view_depth};
pub use tiles::{TileGrid, cone_touches_tile, light_masks, sphere_touches_tile};
pub use zbin::{EMPTY_BIN, ZBinner};

pub const FLOATS_PER_LIGHT: usize = 16;

/// `m * (p, 1)`: a point moved by an affine matrix.
fn transform_point(m: &[f32; 16], [x, y, z]: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|r| m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r])
}

/// `m * (v, 0)`: a direction turned by an affine matrix.
fn transform_dir(m: &[f32; 16], [x, y, z]: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|r| m[r] * x + m[4 + r] * y + m[8 + r] * z)
}
