use noctil_core::{
    FLOATS_PER_LIGHT, TileGrid, cone_touches_tile, light_masks, sphere_touches_tile,
};
use proptest::prelude::*;

fn perspective(fov_y: f32, aspect: f32, offset: [f32; 2]) -> [f32; 16] {
    let f = 1. / (fov_y / 2.).tan();
    let (near, far) = (0.1, 100.);
    let mut m = [0.; 16];
    m[0] = f / aspect;
    m[5] = f;
    m[8] = offset[0];
    m[9] = offset[1];
    m[10] = far / (near - far);
    m[11] = -1.;
    m[14] = far * near / (near - far);
    m
}

fn transform(m: &[f32; 16], p: [f32; 3]) -> [f32; 3] {
    std::array::from_fn(|r| m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r])
}

/// Whether light `k` reaches tile `(tx, ty)` as the GPU tile pass decides it,
/// one tile at a time.
fn reaches(
    sphere: [f32; 4],
    light: &[f32],
    view: &[f32; 16],
    proj: &[f32; 16],
    grid: &TileGrid,
    tx: u32,
    ty: u32,
) -> bool {
    let [x, y, z, r] = sphere;
    let center = transform(view, [x, y, z]);
    if r.is_infinite() {
        return true;
    }
    if r <= 0. || !sphere_touches_tile(center, r, proj, grid, tx, ty) {
        return false;
    }
    let c = [light[8], light[9], light[10]];
    let scale = (c[0] * c[0] + c[1] * c[1] + c[2] * c[2]).sqrt();
    if scale <= 0. || light[15] > 0. {
        return true;
    }
    let cos = (light[11] / scale).clamp(0., 1.);
    let sin = (1. - cos * cos).sqrt();
    let axis = [-c[0] / scale, -c[1] / scale, -c[2] / scale];
    cone_touches_tile(
        [light[0], light[1], light[2]],
        axis,
        cos,
        sin,
        light[3],
        proj,
        grid,
        tx,
        ty,
    )
}

fn view_matrix(eye: [f32; 3], yaw: f32) -> [f32; 16] {
    let (s, c) = yaw.sin_cos();
    let tx = -(c * eye[0] - s * eye[2]);
    let tz = -(s * eye[0] + c * eye[2]);
    [
        c, 0., s, 0., 0., 1., 0., 0., -s, 0., c, 0., tx, -eye[1], tz, 1.,
    ]
}

prop_compose! {
    /// A light in view space, its world sphere, as the binner gives them:
    /// a point, a spot, or a light with a cone slot it must not be culled by.
    fn light()(
        world in prop::array::uniform3(-12f32..12.),
        range in 0.1f32..8.,
        kind in 0u8..5,
        dir in prop::array::uniform3(-1f32..1.),
        cos in -1f32..1.,
        scale in 0.2f32..3.,
        mark in 0.1f32..3.,
    ) -> ([f32; 4], [f32; FLOATS_PER_LIGHT], [f32; 3]) {
        let radius = match kind { 0 => -1., 1 => f32::MAX, _ => range };
        let len = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt().max(1e-3);
        let c = if kind >= 3 { [dir[0] / len * scale, dir[1] / len * scale, dir[2] / len * scale, cos * scale] } else { [0.; 4] };
        // Kind 4 marks a rect or IES light: a last float above 0.
        let t = if kind == 4 { mark } else { 0. };
        let mut light = [0.; FLOATS_PER_LIGHT];
        light[3] = range;
        light[8..12].copy_from_slice(&c);
        light[15] = t;
        ([world[0], world[1], world[2], radius], light, world)
    }
}

proptest! {
    #[test]
    fn masks_match_the_tile_by_tile_test(
        lights in prop::collection::vec(light(), 1..70),
        width in 40u32..300,
        height in 40u32..300,
        tile in prop::sample::select(vec![8u32, 16, 32]),
        eye in prop::array::uniform3(-3f32..3.),
        yaw in -3.2f32..3.2,
        fov in 0.4f32..2.,
        offset in prop::array::uniform2(-0.01f32..0.01),
    ) {
        let grid = TileGrid { width, height, tile };
        let view = view_matrix(eye, yaw);
        let proj = perspective(fov, width as f32 / height as f32, offset);
        let spheres: Vec<[f32; 4]> = lights.iter().map(|l| l.0).collect();
        let mut view_lights = Vec::new();
        for (_, light, world) in &lights {
            let mut l = *light;
            l[0..3].copy_from_slice(&transform(&view, *world));
            view_lights.extend_from_slice(&l);
        }
        let mut masks = Vec::new();
        light_masks(&spheres, &view_lights, &view, &proj, &grid, &mut masks);
        let words = lights.len().div_ceil(32);
        prop_assert_eq!(masks.len(), (grid.tiles_x() * grid.tiles_y()) as usize * words);
        for ty in 0..grid.tiles_y() {
            for tx in 0..grid.tiles_x() {
                for (k, sphere) in spheres.iter().enumerate() {
                    let t = (ty * grid.tiles_x() + tx) as usize;
                    let set = masks[t * words + k / 32] & (1 << (k % 32)) != 0;
                    let light = &view_lights[k * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT];
                    prop_assert_eq!(set, reaches(*sphere, light, &view, &proj, &grid, tx, ty), "light {} tile {},{}", k, tx, ty);
                }
            }
        }
    }
}

#[test]
fn masks_left_from_more_lights_are_cleared() {
    let grid = TileGrid {
        width: 64,
        height: 64,
        tile: 16,
    };
    let view = view_matrix([0.; 3], 0.);
    let proj = perspective(1., 1., [0.; 2]);
    let mut masks = vec![u32::MAX; 1000];
    light_masks(
        &[[0., 0., -5., -1.]],
        &[0.; FLOATS_PER_LIGHT],
        &view,
        &proj,
        &grid,
        &mut masks,
    );
    assert_eq!(masks, vec![0; 16]);
}

/// Tile planes through the eye hold for a perspective projection only:
/// under an orthographic one, every light in view reaches every tile, and a
/// light out of view (negative radius) none.
#[test]
fn every_tile_takes_every_light_in_view_without_perspective() {
    let grid = TileGrid {
        width: 64,
        height: 48,
        tile: 16,
    };
    let view = view_matrix([0.; 3], 0.);
    // Orthographic, ±10 wide and high, near 0.1, far 100.
    let mut proj = [0.; 16];
    proj[0] = 0.1;
    proj[5] = 0.1;
    proj[10] = -2. / 99.9;
    proj[14] = -100.1 / 99.9;
    proj[15] = 1.;
    let mut masks = Vec::new();
    light_masks(
        &[
            [-9.5, 0., -10., 0.5],
            [9., 9., -50., 0.2],
            [0., 0., -5., -1.],
        ],
        &[0.; 3 * FLOATS_PER_LIGHT],
        &view,
        &proj,
        &grid,
        &mut masks,
    );
    assert_eq!(masks, vec![0b011; 12]);
}

/// A light with no end takes every tile, as the GPU tile pass does, even a
/// spot light whose cone faces away from the screen.
#[test]
fn every_tile_takes_a_light_with_no_end() {
    let grid = TileGrid {
        width: 64,
        height: 48,
        tile: 16,
    };
    let view = view_matrix([0.; 3], 0.);
    let proj = perspective(1., 64. / 48., [0.; 2]);
    let mut light = [0.; FLOATS_PER_LIGHT];
    light[..4].copy_from_slice(&[0., 0., -5., f32::INFINITY]);
    // Cone axis along +z, toward the camera and past it.
    light[8..12].copy_from_slice(&[0., 0., -1., 0.9]);
    let mut masks = Vec::new();
    light_masks(
        &[[0., 0., -5., f32::INFINITY]],
        &light,
        &view,
        &proj,
        &grid,
        &mut masks,
    );
    assert_eq!(masks, vec![1; 12]);
}

/// A light that reaches nothing takes no tile, with or without perspective.
#[test]
fn no_tile_takes_a_light_of_no_reach() {
    let grid = TileGrid {
        width: 64,
        height: 48,
        tile: 16,
    };
    let view = view_matrix([0.; 3], 0.);
    let mut ortho = [0.; 16];
    ortho[0] = 0.1;
    ortho[5] = 0.1;
    ortho[10] = -2. / 99.9;
    ortho[14] = -100.1 / 99.9;
    ortho[15] = 1.;
    for proj in [perspective(1., 64. / 48., [0.; 2]), ortho] {
        let mut masks = Vec::new();
        light_masks(
            &[[0., 0., -5., 0.]],
            &[0.; FLOATS_PER_LIGHT],
            &view,
            &proj,
            &grid,
            &mut masks,
        );
        assert_eq!(masks, vec![0; 12]);
    }
}
