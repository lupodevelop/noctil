use noctil_core::{FLOATS_PER_LIGHT, TileGrid, ZBinner, light_masks, sphere_touches_tile};

/// Masks of `spheres` alone, as `light_masks` sets them for lights with no cone.
fn tile_masks(
    spheres: &[[f32; 4]],
    view: &[f32; 16],
    proj: &[f32; 16],
    grid: &TileGrid,
) -> Vec<u32> {
    let mut masks = Vec::new();
    let lights = vec![0.; spheres.len() * FLOATS_PER_LIGHT];
    light_masks(spheres, &lights, view, proj, grid, &mut masks);
    masks
}

use proptest::prelude::*;
use std::f32::consts::TAU;

/// WebGPU-style perspective projection (column-major), with an optional
/// sub-pixel offset as used for temporal jitter.
fn perspective(fov_y: f32, aspect: f32, near: f32, far: f32, jitter: [f32; 2]) -> [f32; 16] {
    let f = 1. / (fov_y / 2.).tan();
    let mut m = [0.; 16];
    m[0] = f / aspect;
    m[5] = f;
    m[8] = jitter[0];
    m[9] = jitter[1];
    m[10] = far / (near - far);
    m[11] = -1.;
    m[14] = far * near / (near - far);
    m
}

fn view_matrix(eye: [f32; 3], yaw: f32) -> [f32; 16] {
    let (s, c) = yaw.sin_cos();
    let tx = -(c * eye[0] - s * eye[2]);
    let tz = -(s * eye[0] + c * eye[2]);
    [
        c, 0., s, 0., 0., 1., 0., 0., -s, 0., c, 0., tx, -eye[1], tz, 1.,
    ]
}

fn transform(m: &[f32; 16], p: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|r| m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r])
}

fn point_light(pos: [f32; 3], distance: f32) -> [f32; FLOATS_PER_LIGHT] {
    [
        pos[0], pos[1], pos[2], distance, 1., 1., 1., 2., 0., 0., 0., -1., 0., 0., 0., 0.,
    ]
}

fn bit(masks: &[u32], grid: &TileGrid, words: usize, tile: (u32, u32), light: usize) -> bool {
    let t = (tile.1 * grid.tiles_x() + tile.0) as usize;
    masks[t * words + light / 32] & (1 << (light % 32)) != 0
}

#[test]
fn grid_covers_partial_tiles() {
    let grid = TileGrid {
        width: 100,
        height: 65,
        tile: 32,
    };
    assert_eq!((grid.tiles_x(), grid.tiles_y()), (4, 3));
}

#[test]
fn sphere_behind_the_camera_touches_no_tile() {
    let grid = TileGrid {
        width: 64,
        height: 64,
        tile: 16,
    };
    let mut z = ZBinner::new(4);
    let ident = [
        1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
    ];
    z.update(&point_light([0., 0., 10.], 3.), &ident, 0.1, 100.);
    let masks = tile_masks(
        z.spheres(),
        &ident,
        &perspective(1., 1., 0.1, 100., [0.; 2]),
        &grid,
    );
    assert!(masks.iter().all(|&m| m == 0));
}

#[test]
fn unbounded_light_touches_every_tile() {
    let grid = TileGrid {
        width: 64,
        height: 48,
        tile: 16,
    };
    let mut z = ZBinner::new(4);
    let ident = [
        1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
    ];
    z.update(&point_light([0., 0., 10.], 0.), &ident, 0.1, 100.);
    let masks = tile_masks(
        z.spheres(),
        &ident,
        &perspective(1., 1., 0.1, 100., [0.; 2]),
        &grid,
    );
    assert!(masks.iter().all(|&m| m == 1));
}

#[test]
fn small_sphere_in_the_middle_touches_only_the_middle_tiles() {
    let grid = TileGrid {
        width: 160,
        height: 160,
        tile: 32,
    };
    let mut z = ZBinner::new(4);
    let ident = [
        1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
    ];
    z.update(&point_light([0., 0., -50.], 0.5), &ident, 0.1, 100.);
    let masks = tile_masks(
        z.spheres(),
        &ident,
        &perspective(1., 1., 0.1, 100., [0.; 2]),
        &grid,
    );
    let touched: Vec<_> = (0..25).filter(|&t| masks[t] != 0).collect();
    assert_eq!(touched, vec![12]);
}

proptest! {
    /// Every light that covers a pixel is in the mask of that pixel's tile.
    /// The case is built backwards: a pixel and a depth give a world point,
    /// and one light is placed so that its sphere contains that point.
    #[test]
    fn masks_are_conservative(
        others in prop::collection::vec((prop::array::uniform3(-30f32..30.), 0.3f32..15.), 0..80),
        eye in prop::array::uniform3(-10f32..10.), yaw in 0f32..TAU,
        fov in 0.4f32..2.0, size in (16u32..400, 16u32..400), tile in prop::sample::select(vec![8u32, 16, 32, 64]),
        jitter in prop::array::uniform2(-0.01f32..0.01),
        pixel in (0f32..1., 0f32..1.), depth in 0.5f32..80.,
        radius in 0.05f32..10., offset in prop::array::uniform3(-1f32..1.), slot in 0usize..80,
    ) {
        let view = view_matrix(eye, yaw);
        let proj = perspective(fov, size.0 as f32 / size.1 as f32, 0.1, 100., jitter);
        let grid = TileGrid { width: size.0, height: size.1, tile };

        let (px, py) = (pixel.0 * size.0 as f32, pixel.1 * size.1 as f32);
        let ndc = [px / size.0 as f32 * 2. - 1., 1. - py / size.1 as f32 * 2.];
        let v = [(ndc[0] + proj[8]) * depth / proj[0], (ndc[1] + proj[9]) * depth / proj[5], -depth];
        // Inverse of view_matrix: rotate by yaw, then move to the eye.
        let (sn, cs) = yaw.sin_cos();
        let world = [cs * v[0] + sn * v[2] + eye[0], v[1] + eye[1], -sn * v[0] + cs * v[2] + eye[2]];
        prop_assert!(transform(&view, world).iter().zip(v).all(|(a, b)| (a - b).abs() < 1e-2));

        let len = (offset.iter().map(|o| o * o).sum::<f32>()).sqrt().max(1.);
        let center: [f32; 3] = std::array::from_fn(|k| world[k] + offset[k] / len * radius * 0.99);
        let mut lights: Vec<([f32; 3], f32)> = others;
        let slot = slot % (lights.len() + 1);
        lights.insert(slot, (center, radius));
        let packed: Vec<f32> = lights.iter().flat_map(|&(p, d)| point_light(p, d)).collect();

        let mut z = ZBinner::new(8);
        z.update(&packed, &view, 0.1, 100.);
        let masks = tile_masks(z.spheres(), &view, &proj, &grid);
        let words = z.spheres().len().div_ceil(32);
        prop_assert_eq!(masks.len(), (grid.tiles_x() * grid.tiles_y()) as usize * words);

        let k = z.order().iter().position(|&i| i as usize == slot).unwrap();
        let tile_xy = ((px as u32).min(size.0 - 1) / tile, (py as u32).min(size.1 - 1) / tile);
        prop_assert!(bit(&masks, &grid, words, tile_xy, k), "light {k} missing from tile {tile_xy:?}");
    }

    /// A sphere clearly inside all four side planes of a tile touches it, and
    /// one clearly outside any of them does not. The plane normals here come
    /// from the cross product of two rays on each plane, not from the
    /// projection rows used by the code under test. The wide offset stands for
    /// off-centre frusta (`setViewOffset`, stereo), not only temporal jitter.
    #[test]
    fn tile_test_is_tight(
        center in prop::array::uniform3(-20f32..20.), radius in 0.01f32..8.,
        fov in 0.4f32..2.0, size in (16u32..400, 16u32..400), tile in prop::sample::select(vec![8u32, 16, 32, 64]),
        jitter in prop::array::uniform2(-0.5f32..0.5), pick in (0f32..1., 0f32..1.),
    ) {
        let proj = perspective(fov, size.0 as f32 / size.1 as f32, 0.1, 100., jitter);
        let grid = TileGrid { width: size.0, height: size.1, tile };
        let tx = (pick.0 * grid.tiles_x() as f32) as u32 % grid.tiles_x();
        let ty = (pick.1 * grid.tiles_y() as f32) as u32 % grid.tiles_y();
        prop_assume!(center[2] - radius < 0.);

        let ndc_x = |px: u32| (px * tile) as f32 / size.0 as f32 * 2. - 1.;
        let ndc_y = |py: u32| 1. - (py * tile) as f32 / size.1 as f32 * 2.;
        // View-space ray through NDC (a, b) at depth 1.
        let ray = |a: f32, b: f32| [(a + proj[8]) / proj[0], (b + proj[9]) / proj[5], -1.];
        let cross = |u: [f32; 3], v: [f32; 3]| [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        let distance = |n: [f32; 3]| {
            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            (n[0] * center[0] + n[1] * center[1] + n[2] * center[2]) / len
        };
        let (l, r) = (ndc_x(tx), ndc_x(tx + 1));
        let (t, b) = (ndc_y(ty), ndc_y(ty + 1));
        // Corner rays run counter-clockwise on screen, so next × current points inwards.
        let corners = [ray(l, b), ray(r, b), ray(r, t), ray(l, t)];
        let gaps: Vec<f32> = (0..4).map(|i| distance(cross(corners[(i + 1) % 4], corners[i])) + radius).collect();

        let margin = 1e-3 * (1. + center.iter().map(|c| c.abs()).sum::<f32>());
        let touches = sphere_touches_tile(center, radius, &proj, &grid, tx, ty);
        if gaps.iter().all(|&g| g > margin) {
            prop_assert!(touches, "inside every plane, gaps {gaps:?}");
        }
        if gaps.iter().any(|&g| g < -margin) {
            prop_assert!(!touches, "outside a plane, gaps {gaps:?}");
        }
    }
}
