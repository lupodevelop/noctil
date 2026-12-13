//! Screen-tile tests of view-space volumes, the reference for the GPU tile
//! pass.

use crate::{FLOATS_PER_LIGHT, transform_dir, transform_point};

/// Screen tiles of `tile` pixels. The last row and column may be partial.
#[derive(Clone, Copy, Debug)]
pub struct TileGrid {
    pub width: u32,
    pub height: u32,
    pub tile: u32,
}

impl TileGrid {
    pub fn tiles_x(&self) -> u32 {
        self.width.div_ceil(self.tile)
    }

    pub fn tiles_y(&self) -> u32 {
        self.height.div_ceil(self.tile)
    }

    /// NDC bounds `[x0, x1, y0, y1]` of tile `(tx, ty)`. Pixel rows grow
    /// downwards, NDC y grows upwards.
    fn ndc(&self, tx: u32, ty: u32) -> [f32; 4] {
        let t = self.tile as f32;
        let (w, h) = (self.width as f32, self.height as f32);
        [
            tx as f32 * t / w * 2.0 - 1.0,
            (tx + 1) as f32 * t / w * 2.0 - 1.0,
            1.0 - (ty + 1) as f32 * t / h * 2.0,
            1.0 - ty as f32 * t / h * 2.0,
        ]
    }
}

/// Whether a view-space sphere reaches the frustum of tile `(tx, ty)`.
///
/// Each tile side is a plane through the eye. With `proj` a perspective
/// projection, a view point has `ndc_x >= a` exactly when
/// `proj[0] * x + (proj[8] + a) * z >= 0`, and likewise for the other sides
/// and for y with `proj[5]`, `proj[9]`. The sphere reaches the tile when it is
/// not entirely outside any of the four planes. The GPU tile pass runs this
/// same test.
pub fn sphere_touches_tile(
    center: [f32; 3],
    radius: f32,
    proj: &[f32; 16],
    grid: &TileGrid,
    tx: u32,
    ty: u32,
) -> bool {
    let [x0, x1, y0, y1] = grid.ndc(tx, ty);
    if center[2] - radius >= 0.0 {
        // Entirely behind the eye: the side planes alone would accept it.
        return false;
    }
    sphere_in_column(center, radius, proj, x0, x1) && sphere_in_row(center, radius, proj, y0, y1)
}

/// The side planes of a tile column, `x0` to `x1` in NDC.
fn sphere_in_column([x, _, z]: [f32; 3], radius: f32, proj: &[f32; 16], x0: f32, x1: f32) -> bool {
    let reaches = |a: f32, b: f32, value: f32| value >= -radius * (a * a + b * b).sqrt();
    reaches(proj[0], proj[8] + x0, proj[0] * x + (proj[8] + x0) * z)
        && reaches(proj[0], proj[8] + x1, -(proj[0] * x + (proj[8] + x1) * z))
}

/// The top and bottom planes of a tile row, `y0` to `y1` in NDC.
fn sphere_in_row([_, y, z]: [f32; 3], radius: f32, proj: &[f32; 16], y0: f32, y1: f32) -> bool {
    let reaches = |a: f32, b: f32, value: f32| value >= -radius * (a * a + b * b).sqrt();
    reaches(proj[5], proj[9] + y0, proj[5] * y + (proj[9] + y0) * z)
        && reaches(proj[5], proj[9] + y1, -(proj[5] * y + (proj[9] + y1) * z))
}

/// Whether the cone of a spot light reaches the frustum of tile `(tx, ty)`:
/// the part of the sphere of radius `range` around `apex` within the
/// half-angle of `axis`, given by its cosine and sine, all in view space
/// with `axis` of unit length. Tighter than the sphere of the cone's reach,
/// which a narrow cone fills a small part of.
///
/// Like `sphere_touches_tile` it takes each side of the tile as a plane
/// through the eye, plus the plane through the eye facing the view. On a
/// plane with inward normal n, the cone's farthest point inwards is its
/// apex, or lies `range` away along the direction of the cone nearest n:
/// n itself when the cone holds it, else the one `angle` from the axis
/// towards n. The cone touches the tile when neither is outside any plane.
#[allow(clippy::too_many_arguments)]
pub fn cone_touches_tile(
    apex: [f32; 3],
    axis: [f32; 3],
    cos: f32,
    sin: f32,
    range: f32,
    proj: &[f32; 16],
    grid: &TileGrid,
    tx: u32,
    ty: u32,
) -> bool {
    let [x0, x1, y0, y1] = grid.ndc(tx, ty);
    let cone = Cone {
        apex,
        axis,
        cos,
        sin,
        range,
    };
    cone.reaches([0.0, 0.0, -1.0]) && cone.in_column(proj, x0, x1) && cone.in_row(proj, y0, y1)
}

struct Cone {
    apex: [f32; 3],
    axis: [f32; 3],
    cos: f32,
    sin: f32,
    range: f32,
}

impl Cone {
    // Tile masks receive camera-space lights. Before sorting, only transform
    // finite spot lights that passed the sphere test.
    fn from_light(light: &[f32], view: Option<&[f32; 16]>) -> Option<Self> {
        if light[3] <= 0.0 || light[15] > 0.0 || light[7] < 0.0 {
            return None;
        }
        let mut c = [light[8], light[9], light[10]];
        if c == [0.0; 3] {
            return None;
        }
        let mut apex = [light[0], light[1], light[2]];
        if let Some(view) = view {
            apex = transform_point(view, apex);
            c = transform_dir(view, c);
        }
        let scale = (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt();
        let cos = (light[11] / scale).clamp(0.0, 1.0);
        Some(Self {
            apex,
            axis: c.map(|v| -v / scale),
            cos,
            sin: (1.0 - cos * cos).sqrt(),
            range: light[3],
        })
    }

    /// Whether the cone is not entirely outside the plane through the eye
    /// with inward normal `n`.
    fn reaches(&self, n: [f32; 3]) -> bool {
        let dot = |v: [f32; 3]| n[0] * v[0] + n[1] * v[1] + n[2] * v[2];
        let len = dot(n).sqrt();
        let along = dot(self.axis);
        // Farthest the cone's directions go along n, times |n|.
        let most = if along >= self.cos * len {
            len
        } else {
            along * self.cos + (len * len - along * along).max(0.0).sqrt() * self.sin
        };
        let at = dot(self.apex);
        at.max(at + self.range * most) >= 0.0
    }

    fn in_column(&self, proj: &[f32; 16], x0: f32, x1: f32) -> bool {
        self.reaches([proj[0], 0.0, proj[8] + x0]) && self.reaches([-proj[0], 0.0, -(proj[8] + x1)])
    }

    fn in_row(&self, proj: &[f32; 16], y0: f32, y1: f32) -> bool {
        self.reaches([0.0, proj[5], proj[9] + y0]) && self.reaches([0.0, -proj[5], -(proj[9] + y1)])
    }
}

/// Apply the tile cone test to the whole screen before ranking lights.
pub(crate) fn cone_in_view(light: &[f32], view: &[f32; 16], proj: &[f32; 16]) -> bool {
    Cone::from_light(light, Some(view)).is_none_or(|cone| {
        cone.reaches([0.0, 0.0, -1.0])
            && cone.in_column(proj, -1.0, 1.0)
            && cone.in_row(proj, -1.0, 1.0)
    })
}

/// Tile masks of the sorted lights, set as the GPU tile pass sets them, into
/// `masks` (resized): one bit per light per tile, tiles in row order,
/// `ceil(lights / 32)` words per tile, bit `k % 32` of word `k / 32` for
/// light `k`.
///
/// `spheres` are the lights' world bounding spheres: a negative radius marks
/// a light out of view, an infinite one a light with no end, which takes
/// every tile. `view_lights` are the lights packed in camera space. A spot
/// light's cone must reach the tile too, unless its last float is above 0:
/// a rect light's aspect or an IES light's profile layer, which have no cone
/// there.
///
/// The side planes of a tile depend on its column alone, the top and bottom
/// ones on its row, so each light tests every column and every row once,
/// then sets the tiles both pass: no per-tile test. The planes pass through
/// the eye, as with a perspective projection only: under any other, every
/// light in view reaches every tile.
pub fn light_masks(
    spheres: &[[f32; 4]],
    view_lights: &[f32],
    view: &[f32; 16],
    proj: &[f32; 16],
    grid: &TileGrid,
    masks: &mut Vec<u32>,
) {
    let (cols, rows) = (grid.tiles_x() as usize, grid.tiles_y() as usize);
    let words = spheres.len().div_ceil(32);
    masks.clear();
    masks.resize(cols * rows * words, 0);
    let mut in_cols = vec![false; cols];
    let mut in_rows = vec![false; rows];
    let perspective = proj[15] == 0.0;
    for (k, &[x, y, z, radius]) in spheres.iter().enumerate() {
        let (word, bit) = (k / 32, 1u32 << (k % 32));
        if radius.is_infinite() || (!perspective && radius > 0.0) {
            masks
                .iter_mut()
                .skip(word)
                .step_by(words)
                .for_each(|m| *m |= bit);
            continue;
        }
        let center = transform_point(view, [x, y, z]);
        if radius <= 0.0 || center[2] - radius >= 0.0 {
            continue;
        }
        let light = &view_lights[k * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT];
        let cone = Cone::from_light(light, None);
        if cone
            .as_ref()
            .is_some_and(|cone| !cone.reaches([0.0, 0.0, -1.0]))
        {
            continue;
        }
        for (tx, hit) in in_cols.iter_mut().enumerate() {
            let [x0, x1, _, _] = grid.ndc(tx as u32, 0);
            *hit = sphere_in_column(center, radius, proj, x0, x1)
                && cone
                    .as_ref()
                    .is_none_or(|cone| cone.in_column(proj, x0, x1));
        }
        for (ty, hit) in in_rows.iter_mut().enumerate() {
            let [_, _, y0, y1] = grid.ndc(0, ty as u32);
            *hit = sphere_in_row(center, radius, proj, y0, y1)
                && cone.as_ref().is_none_or(|cone| cone.in_row(proj, y0, y1));
        }
        for ty in (0..rows).filter(|&ty| in_rows[ty]) {
            for tx in (0..cols).filter(|&tx| in_cols[tx]) {
                masks[(ty * cols + tx) * words + word] |= bit;
            }
        }
    }
}
