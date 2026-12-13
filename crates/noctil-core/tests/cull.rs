use noctil_core::{FLOATS_PER_LIGHT, TileGrid, ZBinner, light_masks};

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

const IDENTITY: [f32; 16] = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

/// WebGPU-style perspective projection (column-major), with an optional
/// offset as off-centre frusta and temporal jitter have.
fn perspective(fov_y: f32, aspect: f32, near: f32, far: f32, offset: [f32; 2]) -> [f32; 16] {
    let f = 1. / (fov_y / 2.).tan();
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

fn pack(lights: &[([f32; 3], f32)]) -> Vec<f32> {
    lights
        .iter()
        .flat_map(|&(p, d)| point_light(p, d))
        .collect()
}

/// How far inside the view frustum the nearest point of a view-space sphere
/// is, per plane: negative when the sphere is entirely outside that plane.
/// The side plane normals come from the cross product of two corner rays,
/// not from the projection rows the code under test uses.
fn gaps(center: [f32; 3], radius: f32, proj: &[f32; 16], near: f32, far: f32) -> Vec<f32> {
    let ray = |a: f32, b: f32| [(a + proj[8]) / proj[0], (b + proj[9]) / proj[5], -1.];
    let cross = |u: [f32; 3], v: [f32; 3]| {
        [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ]
    };
    let distance = |n: [f32; 3]| {
        let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
        (n[0] * center[0] + n[1] * center[1] + n[2] * center[2]) / len
    };
    // Counter-clockwise on screen, so next × current points inwards.
    let corners = [ray(-1., -1.), ray(1., -1.), ray(1., 1.), ray(-1., 1.)];
    let depth = -center[2];
    (0..4)
        .map(|i| distance(cross(corners[(i + 1) % 4], corners[i])) + radius)
        .chain([depth + radius - near, far - (depth - radius)])
        .collect()
}

#[test]
fn only_lights_reaching_the_view_are_kept() {
    let proj = perspective(1., 1., 0.1, 100., [0.; 2]);
    let lights = pack(&[
        ([0., 0., 10.], 3.),    // behind the camera
        ([0., 0., -20.], 3.),   // in view
        ([0., 0., -150.], 3.),  // past far
        ([-60., 0., -20.], 3.), // left of the view
        ([0., 60., -20.], 3.),  // above the view
        ([3., 1., -8.], 2.),    // in view, nearer
    ]);
    let mut z = ZBinner::new(16);
    z.update_visible(&lights, &IDENTITY, &proj, 0.1, 100.);
    assert_eq!(z.order(), &[5, 1]);
    assert_eq!(z.spheres().len(), 2);
    assert_eq!(z.depth_ranges().len(), 2);
    assert_eq!(z.view_lights().len(), 2 * FLOATS_PER_LIGHT);
    assert_eq!(z.view_lights()[..3], [3., 1., -8.]);
}

#[test]
fn a_light_that_just_touches_near_or_far_is_kept() {
    let proj = perspective(1., 1., 1., 100., [0.; 2]);
    let mut z = ZBinner::new(4);
    // Depths -4 and 105, radius 5: the spheres end exactly on the planes.
    z.update_visible(
        &pack(&[([0., 0., 4.], 5.), ([0., 0., -105.], 5.)]),
        &IDENTITY,
        &proj,
        1.,
        100.,
    );
    assert_eq!(z.order().len(), 2);
    z.update_visible(
        &pack(&[([0., 0., 4.5], 5.), ([0., 0., -105.5], 5.)]),
        &IDENTITY,
        &proj,
        1.,
        100.,
    );
    assert_eq!(z.order().len(), 0);
}

#[test]
fn a_light_switched_off_is_left_out() {
    let proj = perspective(1., 1., 0.1, 100., [0.; 2]);
    let mut lights = pack(&[
        ([0., 0., -20.], 3.),
        ([1., 0., -10.], 3.),
        ([0., 1., -15.], 0.),
    ]);
    // The second and third give no light: black, whatever their reach.
    for dark in [1, 2] {
        lights[dark * FLOATS_PER_LIGHT + 4..][..3].fill(0.);
    }
    let mut z = ZBinner::new(4);
    z.update_visible(&lights, &IDENTITY, &proj, 0.1, 100.);
    assert_eq!(z.order(), &[0]);
    // Any one colour channel is enough to be kept.
    for channel in 4..7 {
        lights[FLOATS_PER_LIGHT + 4..][..3].fill(0.);
        lights[FLOATS_PER_LIGHT + channel] = 0.01;
        z.update_visible(&lights, &IDENTITY, &proj, 0.1, 100.);
        assert_eq!(z.order(), &[1, 0], "channel {channel}");
    }
    // Without culling every light stays.
    z.update(&lights, &IDENTITY, 0.1, 100.);
    assert_eq!(z.order().len(), 3);
}

#[test]
fn an_unbounded_light_is_kept_wherever_it_is() {
    let proj = perspective(1., 1., 0.1, 100., [0.; 2]);
    let mut z = ZBinner::new(4);
    z.update_visible(
        &pack(&[([0., 0., 500.], 0.), ([900., 0., -5.], 0.)]),
        &IDENTITY,
        &proj,
        0.1,
        100.,
    );
    assert_eq!(z.order().len(), 2);
    assert!(z.bins().iter().all(|&bin| bin == [0, 1]));
}

#[test]
fn update_keeps_every_light() {
    let mut z = ZBinner::new(4);
    z.update(
        &pack(&[([0., 0., 10.], 3.), ([0., 0., -20.], 3.)]),
        &IDENTITY,
        0.1,
        100.,
    );
    assert_eq!(z.order().len(), 2);
}

proptest! {
    /// What the fragments rely on: a light that covers a visible point is
    /// kept, listed by the bin of the point's depth and set in the mask of
    /// its tile. The case is built backwards, from a pixel and a depth.
    #[test]
    fn a_light_covering_a_visible_point_is_kept(
        others in prop::collection::vec((prop::array::uniform3(-60f32..60.), 0.3f32..15.), 0..80),
        eye in prop::array::uniform3(-10f32..10.), yaw in 0f32..TAU,
        fov in 0.4f32..2.0, size in (16u32..400, 16u32..400),
        offset in prop::array::uniform2(-0.3f32..0.3),
        pixel in (0f32..1., 0f32..1.), depth in 0.5f32..80.,
        radius in 0.05f32..10., toward in prop::array::uniform3(-1f32..1.), slot in 0usize..80,
        bins in 1usize..64,
    ) {
        let (near, far) = (0.1, 100.);
        let view = view_matrix(eye, yaw);
        let proj = perspective(fov, size.0 as f32 / size.1 as f32, near, far, offset);
        let grid = TileGrid { width: size.0, height: size.1, tile: 16 };

        let (px, py) = (pixel.0 * size.0 as f32, pixel.1 * size.1 as f32);
        let ndc = [px / size.0 as f32 * 2. - 1., 1. - py / size.1 as f32 * 2.];
        let v = [(ndc[0] + proj[8]) * depth / proj[0], (ndc[1] + proj[9]) * depth / proj[5], -depth];
        let (sn, cs) = yaw.sin_cos();
        let world = [cs * v[0] + sn * v[2] + eye[0], v[1] + eye[1], -sn * v[0] + cs * v[2] + eye[2]];

        let len = (toward.iter().map(|o| o * o).sum::<f32>()).sqrt().max(1.);
        let center: [f32; 3] = std::array::from_fn(|k| world[k] + toward[k] / len * radius * 0.99);
        let mut lights = others;
        let slot = slot % (lights.len() + 1);
        lights.insert(slot, (center, radius));

        let mut z = ZBinner::new(bins);
        z.update_visible(&pack(&lights), &view, &proj, near, far);
        let k = z.order().iter().position(|&i| i as usize == slot);
        prop_assert!(k.is_some(), "light {slot} was dropped");
        let k = k.unwrap();

        let [min, max] = z.bins()[z.bin_of(depth)];
        prop_assert!(min as usize <= k && k <= max as usize, "light {k} missing from its bin [{min}, {max}]");

        let masks = tile_masks(z.spheres(), &view, &proj, &grid);
        let words = z.spheres().len().div_ceil(32);
        let tile = ((py as u32).min(size.1 - 1) / 16 * grid.tiles_x() + (px as u32).min(size.0 - 1) / 16) as usize;
        prop_assert!(masks[tile * words + k / 32] & (1 << (k % 32)) != 0, "light {k} missing from its tile");
    }

    /// A light clearly inside every plane of the frustum is kept, and one
    /// clearly outside any of them is dropped.
    #[test]
    fn culling_is_tight(
        lights in prop::collection::vec((prop::array::uniform3(-80f32..80.), 0.1f32..20.), 1..40),
        eye in prop::array::uniform3(-10f32..10.), yaw in 0f32..TAU,
        fov in 0.4f32..2.0, aspect in 0.4f32..2.5, offset in prop::array::uniform2(-0.3f32..0.3),
        near in 0.05f32..2., span in 5f32..200.,
    ) {
        let far = near + span;
        let view = view_matrix(eye, yaw);
        let proj = perspective(fov, aspect, near, far, offset);
        let mut z = ZBinner::new(8);
        z.update_visible(&pack(&lights), &view, &proj, near, far);
        for (i, &(position, radius)) in lights.iter().enumerate() {
            let center = transform(&view, position);
            let gaps = gaps(center, radius, &proj, near, far);
            let margin = 1e-3 * (1. + center.iter().map(|c| c.abs()).sum::<f32>());
            let kept = z.order().contains(&(i as u32));
            // Behind the eye the side planes say nothing: such a sphere is out.
            let behind = center[2] - radius >= margin;
            if gaps.iter().all(|&g| g > margin) && center[2] - radius < -margin {
                prop_assert!(kept, "light {i} inside every plane was dropped, gaps {gaps:?}");
            }
            if gaps.iter().any(|&g| g < -margin) || behind {
                prop_assert!(!kept, "light {i} outside a plane was kept, gaps {gaps:?}");
            }
        }
    }

    /// Culling only removes lights: those kept come out as without it, in
    /// the same order.
    #[test]
    fn kept_lights_come_out_as_without_culling(
        lights in prop::collection::vec((prop::array::uniform3(-80f32..80.), 0.1f32..20.), 0..60),
        eye in prop::array::uniform3(-10f32..10.), yaw in 0f32..TAU, fov in 0.4f32..2.0,
    ) {
        let (near, far) = (0.1, 100.);
        let view = view_matrix(eye, yaw);
        let proj = perspective(fov, 1.5, near, far, [0.; 2]);
        let packed = pack(&lights);
        let mut all = ZBinner::new(8);
        all.update(&packed, &view, near, far);
        let mut seen = ZBinner::new(8);
        seen.update_visible(&packed, &view, &proj, near, far);

        let kept: Vec<usize> = (0..all.order().len()).filter(|&k| seen.order().contains(&all.order()[k])).collect();
        prop_assert_eq!(kept.len(), seen.order().len());
        for (k, &from) in kept.iter().enumerate() {
            prop_assert_eq!(seen.order()[k], all.order()[from]);
            prop_assert_eq!(seen.spheres()[k], all.spheres()[from]);
            prop_assert_eq!(seen.depth_ranges()[k], all.depth_ranges()[from]);
            prop_assert_eq!(&seen.view_lights()[k * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT], &all.view_lights()[from * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT]);
        }
    }
}

#[test]
fn offscreen_cones_do_not_spend_the_light_limit() {
    let proj = perspective(1., 1., 0.1, 100., [0.; 2]);
    let mut spot = point_light([4., 0., -5.], 10.);
    spot[4] = 1000.;
    spot[9] = -1.;
    spot[11] = 0.05_f32.cos();
    let point = point_light([0., 0., -5.], 1.);
    let mut z = ZBinner::new(16);
    z.set_limit(1);
    // The sphere crosses the right plane but the narrow beam points up.
    z.update_visible(&[spot, point].concat(), &IDENTITY, &proj, 0.1, 100.);
    assert_eq!(z.order(), &[1]);
    // Aim through the view from the same offscreen position.
    spot[8] = 1.;
    spot[9] = 0.;
    z.update_visible(&[spot, point].concat(), &IDENTITY, &proj, 0.1, 100.);
    assert_eq!(z.order(), &[0]);
}
