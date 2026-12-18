use noctil_core::{FLOATS_PER_LIGHT, ZBinner, importance};
use proptest::prelude::*;

const IDENTITY: [f32; 16] = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

/// Looking down -z, 90° wide, from the origin.
fn projection(near: f32, far: f32) -> [f32; 16] {
    let mut m = [0.; 16];
    m[0] = 1.;
    m[5] = 1.;
    m[10] = far / (near - far);
    m[11] = -1.;
    m[14] = far * near / (near - far);
    m
}

/// A white point light of `brightness` at `depth` in front of the camera.
fn light(x: f32, depth: f32, distance: f32, brightness: f32) -> [f32; FLOATS_PER_LIGHT] {
    let b = brightness;
    [
        x, 0., -depth, distance, b, b, b, 2., 0., 0., 0., -1., 0., 0., 0., 0.,
    ]
}

fn kept(z: &ZBinner) -> Vec<u32> {
    let mut k = z.order().to_vec();
    k.sort_unstable();
    k
}

fn run(z: &mut ZBinner, lights: &[[f32; FLOATS_PER_LIGHT]]) -> Vec<u32> {
    let flat: Vec<f32> = lights.iter().flatten().copied().collect();
    z.update_visible(&flat, &IDENTITY, &projection(0.1, 100.), 0.1, 100.);
    kept(z)
}

#[test]
fn candidates_exclude_culled_lights_but_include_those_over_budget() {
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    let lights = [
        light(0., 5., 2., 1.),
        light(1., 6., 2., 0.1),
        light(0., 200., 2., 1.),
    ];
    assert_eq!(run(&mut z, &lights), vec![0]);
    assert_eq!(z.candidates(), 2);
    run(&mut z, &[]);
    assert_eq!(z.candidates(), 0);
}

#[test]
fn keeps_every_light_within_the_limit() {
    let mut z = ZBinner::new(8);
    z.set_limit(3);
    let lights = [
        light(0., 5., 2., 1.),
        light(1., 6., 2., 0.1),
        light(-1., 7., 2., 3.),
    ];
    assert_eq!(run(&mut z, &lights), vec![0, 1, 2]);
}

#[test]
fn keeps_the_brightest_of_lights_alike_but_for_brightness() {
    let mut z = ZBinner::new(8);
    z.set_limit(2);
    let lights = [
        light(0., 10., 2., 1.),
        light(1., 10., 2., 4.),
        light(-1., 10., 2., 0.5),
        light(2., 10., 2., 2.),
    ];
    assert_eq!(run(&mut z, &lights), vec![1, 3]);
}

/// A light of one colour only, `[r, g, b]`, at 10 m.
fn coloured(x: f32, rgb: [f32; 3]) -> [f32; FLOATS_PER_LIGHT] {
    let mut l = light(x, 10., 2., 0.);
    l[4..7].copy_from_slice(&rgb);
    l
}

#[test]
fn weighs_colours_by_how_bright_they_look() {
    // Luminance: red 0.21, green 0.36, blue 0.14, though blue carries the most.
    let lights = [
        coloured(0., [1., 0., 0.]),
        coloured(1., [0., 0.5, 0.]),
        coloured(-1., [0., 0., 2.]),
    ];
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    assert_eq!(run(&mut z, &lights), vec![1]);
    let mut z = ZBinner::new(8);
    z.set_limit(2);
    assert_eq!(run(&mut z, &lights), vec![0, 1]);
    // Blue still counts for something: it beats a dim white light.
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    assert_eq!(
        run(
            &mut z,
            &[coloured(0., [0., 0., 2.]), light(1., 10., 2., 0.1)]
        ),
        vec![0]
    );
    // A weak green loses to a red that looks brighter.
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    assert_eq!(
        run(
            &mut z,
            &[coloured(0., [0., 0.2, 0.]), coloured(1., [1., 0., 0.])]
        ),
        vec![1]
    );
}

#[test]
fn weighs_reach_by_the_share_of_the_view_squared() {
    // Bright but covering 0.3 of the way: 2 · 0.09 = 0.18. Dim around the camera: 0.25.
    let lights = [light(0., 20., 6., 2.), light(0., 1., 3., 0.25)];
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    assert_eq!(run(&mut z, &lights), vec![1]);
}

#[test]
fn measures_distance_from_the_camera_where_it_stands() {
    // A camera at (4, 1, 20) turned by `yaw` about y. Lights are placed by
    // where the camera sees them, so the world positions mix every axis.
    let (eye, yaw) = ([4f32, 1., 20.], 0.7f32);
    let (sn, cs) = yaw.sin_cos();
    let view = [
        cs,
        0.,
        sn,
        0.,
        0.,
        1.,
        0.,
        0.,
        -sn,
        0.,
        cs,
        0.,
        -(cs * eye[0] - sn * eye[2]),
        -eye[1],
        -(sn * eye[0] + cs * eye[2]),
        1.,
    ];
    let world = |v: [f32; 3]| {
        [
            cs * v[0] + sn * v[2] + eye[0],
            v[1] + eye[1],
            -sn * v[0] + cs * v[2] + eye[2],
        ]
    };
    let placed = |v: [f32; 3]| {
        let mut l = light(0., 0., 2., 1.);
        l[..3].copy_from_slice(&world(v));
        l
    };
    // Six metres off to the side and up, and 25 m straight ahead.
    let near_one = placed([3., 2., -5.]);
    let far_one = placed([0., 0., -25.]);
    let flat: Vec<f32> = [far_one, near_one].iter().flatten().copied().collect();
    let (near, far) = (0.1, 100.);
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    z.update_visible(&flat, &view, &projection(near, far), near, far);
    assert_eq!(kept(&z), vec![1]);
}

proptest! {
    /// Importance is luminance times `(radius / distance)²`, the distance
    /// taken in the camera's space, wherever the camera stands and turns.
    #[test]
    fn importance_is_luminance_over_squared_distance_in_view(
        eye in prop::array::uniform3(-20f32..20.), yaw in 0f32..std::f32::consts::TAU,
        v in prop::array::uniform3(-30f32..30.), rgb in prop::array::uniform3(0f32..5.), radius in 0.1f32..5.,
    ) {
        let (sn, cs) = yaw.sin_cos();
        let view = [
            cs, 0., sn, 0., 0., 1., 0., 0., -sn, 0., cs, 0., -(cs * eye[0] - sn * eye[2]), -eye[1], -(sn * eye[0] + cs * eye[2]), 1.,
        ];
        let mut l = light(0., 0., radius, 0.);
        l[..3].copy_from_slice(&[cs * v[0] + sn * v[2] + eye[0], v[1] + eye[1], -sn * v[0] + cs * v[2] + eye[2]]);
        l[4..7].copy_from_slice(&rgb);
        let luminance = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
        let distance = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        let cover = (radius / distance).min(1.);
        let want = luminance * cover * cover;
        prop_assert!((importance(&l, &view) - want).abs() <= 1e-3 * want.max(1e-3), "{} vs {want}", importance(&l, &view));
    }
}

#[test]
fn keeps_the_nearest_of_lights_alike_but_for_distance() {
    let mut z = ZBinner::new(8);
    z.set_limit(2);
    let lights = [
        light(0., 40., 2., 1.),
        light(1., 5., 2., 1.),
        light(-1., 20., 2., 1.),
        light(2., 10., 2., 1.),
    ];
    assert_eq!(run(&mut z, &lights), vec![1, 3]);
}

#[test]
fn counts_lights_that_reach_the_camera_as_wholly_seen() {
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    // The camera is inside the first light's reach: nearer still does not help the second.
    let lights = [light(0., 1., 4., 1.), light(0.5, 0.5, 4., 0.9)];
    assert_eq!(run(&mut z, &lights), vec![0]);
}

#[test]
fn keeps_a_light_it_kept_until_another_is_clearly_more_important() {
    let mut z = ZBinner::new(8);
    z.set_limit(1);
    assert_eq!(
        run(&mut z, &[light(0., 10., 2., 1.), light(1., 10., 2., 0.9)]),
        vec![0]
    );
    // Slightly brighter now: the kept light stays, no flicker at the margin.
    assert_eq!(
        run(&mut z, &[light(0., 10., 2., 1.), light(1., 10., 2., 1.2)]),
        vec![0]
    );
    // Twice as bright: it takes the place.
    assert_eq!(
        run(&mut z, &[light(0., 10., 2., 1.), light(1., 10., 2., 2.)]),
        vec![1]
    );
}

#[test]
fn still_sorts_the_kept_lights_by_depth() {
    let mut z = ZBinner::new(8);
    z.set_limit(3);
    let lights = [
        light(0., 30., 2., 9.),
        light(1., 5., 2., 1.),
        light(-1., 20., 2., 9.),
        light(2., 50., 2., 0.1),
        light(0., 10., 2., 9.),
    ];
    run(&mut z, &lights);
    let near: Vec<f32> = z.depth_ranges().iter().map(|r| r[0]).collect();
    assert!(near.windows(2).all(|w| w[0] <= w[1]));
    assert_eq!(z.order().len(), 3);
}

proptest! {
    /// With nothing kept before, the lights kept are exactly the brightest
    /// of lights alike but for brightness, as many as the limit allows.
    #[test]
    fn first_frame_keeps_the_brightest(
        brightness in prop::collection::btree_set(1u32..100_000, 1..60),
        limit in 1usize..80,
    ) {
        let brightness: Vec<f32> = brightness.into_iter().map(|b| b as f32 / 1000.).collect();
        // Shuffled positions on a ring at one distance, all in view.
        let lights: Vec<_> = brightness.iter().enumerate().map(|(i, &b)| {
            let a = (i as f32 * 2.399) % 1.2 - 0.6;
            light(10. * a.sin(), 10. * a.cos(), 1., b)
        }).collect();
        let mut z = ZBinner::new(16);
        z.set_limit(limit);
        let got = run(&mut z, &lights);
        let mut by: Vec<usize> = (0..lights.len()).collect();
        by.sort_by(|&a, &b| brightness[b].total_cmp(&brightness[a]));
        let mut want: Vec<u32> = by.into_iter().take(limit).map(|i| i as u32).collect();
        want.sort_unstable();
        prop_assert_eq!(got, want);
    }
}
