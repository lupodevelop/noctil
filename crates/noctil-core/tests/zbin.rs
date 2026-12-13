use noctil_core::{EMPTY_BIN, FLOATS_PER_LIGHT, Sphere, ZBinner, bounding_sphere, view_depth};
use proptest::prelude::*;
use std::f32::consts::TAU;

const IDENTITY: [f32; 16] = [
    1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.,
];

fn point_light(pos: [f32; 3], distance: f32) -> [f32; FLOATS_PER_LIGHT] {
    [
        pos[0], pos[1], pos[2], distance, 1., 1., 1., 2., 0., 0., 0., -1., 0., 0., 0., 0.,
    ]
}

/// Packs a spot light the way `packLights` does: the stored direction points
/// from the target to the light and is scaled by 1 / (penumbraCos - coneCos).
fn spot_light(
    pos: [f32; 3],
    axis: [f32; 3],
    angle: f32,
    penumbra: f32,
    distance: f32,
) -> [f32; FLOATS_PER_LIGHT] {
    let cone_cos = angle.cos();
    let penumbra_cos = (angle * (1. - penumbra)).cos();
    let scale = 1. / (penumbra_cos - cone_cos).max(1e-4);
    [
        pos[0],
        pos[1],
        pos[2],
        distance,
        1.,
        1.,
        1.,
        2.,
        -axis[0] * scale,
        -axis[1] * scale,
        -axis[2] * scale,
        cone_cos * scale,
        0.,
        0.,
        0.,
        0.,
    ]
}

/// A tube light: a point light stretched along `half` both ways from `pos`.
fn tube_light(pos: [f32; 3], half: [f32; 3], distance: f32) -> [f32; FLOATS_PER_LIGHT] {
    let mut light = point_light(pos, distance);
    light[12..15].copy_from_slice(&half);
    light
}

/// A rect area light at `pos`, lighting the side away from unit `back`:
/// half its width `half`, at right angles to `back`, and height over width
/// `ratio`.
fn rect_light(
    pos: [f32; 3],
    back: [f32; 3],
    half: [f32; 3],
    ratio: f32,
    distance: f32,
) -> [f32; FLOATS_PER_LIGHT] {
    let mut light = point_light(pos, distance);
    light[7] = -1.;
    light[8..11].copy_from_slice(&back);
    light[11] = 0.;
    light[12..15].copy_from_slice(&half);
    light[15] = ratio;
    light
}

fn cross(a: [f32; 3], b: [f32; 3]) -> [f32; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn normalize(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    [v[0] / l, v[1] / l, v[2] / l]
}

fn dist(a: [f32; 3], b: [f32; 3]) -> f32 {
    ((a[0] - b[0]).powi(2) + (a[1] - b[1]).powi(2) + (a[2] - b[2]).powi(2)).sqrt()
}

fn inside(s: &Sphere, p: [f32; 3]) -> bool {
    dist(s.center, p) <= s.radius * (1. + 1e-4) + 1e-4
}

/// A view matrix (column-major, like Three.js) for a camera at `eye`
/// looking along -z after a rotation of `yaw` around y.
fn view_matrix(eye: [f32; 3], yaw: f32) -> [f32; 16] {
    let (s, c) = yaw.sin_cos();
    // Inverse of translate(eye) * rotateY(yaw): rotateY(-yaw) * translate(-eye).
    let tx = -(c * eye[0] - s * eye[2]);
    let tz = -(s * eye[0] + c * eye[2]);
    [
        c, 0., s, 0., 0., 1., 0., 0., -s, 0., c, 0., tx, -eye[1], tz, 1.,
    ]
}

fn vec3() -> impl Strategy<Value = [f32; 3]> {
    prop::array::uniform3(-50f32..50.)
}

fn unit() -> impl Strategy<Value = [f32; 3]> {
    prop::array::uniform3(-1f32..1.)
        .prop_filter("non-zero", |v| v.iter().map(|x| x * x).sum::<f32>() > 0.01)
        .prop_map(normalize)
}

fn lights(max: usize) -> impl Strategy<Value = Vec<f32>> {
    prop::collection::vec(
        (
            vec3(),
            0.5f32..20.,
            unit(),
            0.05f32..1.5,
            0f32..1.,
            any::<bool>(),
        ),
        0..max,
    )
    .prop_map(|ls| {
        ls.into_iter()
            .flat_map(|(p, d, axis, angle, pen, spot)| {
                if spot {
                    spot_light(p, axis, angle, pen, d)
                } else {
                    point_light(p, d)
                }
            })
            .collect()
    })
}

#[test]
fn point_light_sphere_is_its_range() {
    let s = bounding_sphere(&point_light([1., 2., 3.], 7.));
    assert_eq!(
        s,
        Sphere {
            center: [1., 2., 3.],
            radius: 7.
        }
    );
}

#[test]
fn zero_distance_means_unbounded() {
    assert_eq!(
        bounding_sphere(&point_light([0.; 3], 0.)).radius,
        f32::INFINITY
    );
    assert_eq!(
        bounding_sphere(&spot_light([0.; 3], [0., -1., 0.], 0.5, 0.2, 0.)).radius,
        f32::INFINITY
    );
}

#[test]
fn view_depth_is_distance_in_front_of_the_camera() {
    let view = view_matrix([0., 0., 10.], 0.);
    assert!((view_depth(&view, [0., 0., 0.]) - 10.).abs() < 1e-5);
    assert!((view_depth(&view, [3., 4., 10.]) - 0.).abs() < 1e-5);
}

#[test]
fn no_lights_leaves_every_bin_empty() {
    let mut z = ZBinner::new(16);
    z.update(&[], &IDENTITY, 0.1, 100.);
    assert!(z.bins().iter().all(|b| *b == EMPTY_BIN));
    assert!(z.view_lights().is_empty());
}

#[test]
fn light_behind_the_camera_or_past_far_covers_no_bin() {
    let mut z = ZBinner::new(16);
    let behind = point_light([0., 0., 20.], 5.);
    let past_far = point_light([0., 0., -200.], 5.);
    z.update(&[behind, past_far].concat(), &IDENTITY, 0.1, 100.);
    assert!(z.bins().iter().all(|b| *b == EMPTY_BIN));
}

#[test]
fn unbounded_light_covers_every_bin() {
    let mut z = ZBinner::new(16);
    z.update(&point_light([0., 0., -5.], 0.), &IDENTITY, 0.1, 100.);
    assert!(z.bins().iter().all(|b| *b == [0, 0]));
}

#[test]
fn growing_the_light_count_keeps_working() {
    let mut z = ZBinner::new(8);
    z.update(&point_light([0., 0., -5.], 1.), &IDENTITY, 0.1, 100.);
    let many: Vec<f32> = (0..100)
        .flat_map(|i| point_light([0., 0., -(i as f32)], 1.))
        .collect();
    z.update(&many, &IDENTITY, 0.1, 100.);
    assert_eq!(z.order().len(), 100);
}

#[test]
fn a_tube_light_reaches_its_range_from_every_point_of_its_segment() {
    let s = bounding_sphere(&tube_light([1., 2., 3.], [0.3, 0., 0.4], 2.));
    assert_eq!(s.center, [1., 2., 3.]);
    assert!((s.radius - 2.5).abs() < 1e-6);
}

#[test]
fn a_rect_light_reaches_its_range_from_every_point_of_it() {
    // Half sides 0.5 and 1.2: half the diagonal is 1.3.
    let s = bounding_sphere(&rect_light(
        [1., 2., 3.],
        [0., 0., 1.],
        [0.5, 0., 0.],
        2.4,
        2.,
    ));
    assert_eq!(s.center, [1., 2., 3.]);
    assert!((s.radius - 3.3).abs() < 1e-6);
}

#[test]
fn a_spot_light_lit_by_a_profile_reaches_its_whole_range() {
    // An IES spot light: its back, and a cone that takes in everything.
    let mut light = point_light([1., 2., 3.], 5.);
    light[8..12].copy_from_slice(&[0., 0., 1., -1.]);
    let s = bounding_sphere(&light);
    assert_eq!(s.center, [1., 2., 3.]);
    assert!((s.radius - 5.).abs() < 1e-6);
}

#[test]
fn a_spot_light_with_no_falloff_keeps_the_sphere_of_its_cone() {
    let mut light = spot_light([0.; 3], [0., -1., 0.], 0.5, 0.2, 4.);
    let cone = bounding_sphere(&light);
    light[7] = 0.;
    assert_eq!(bounding_sphere(&light), cone);
    assert!(cone.radius < 4.);
}

proptest! {
    #[test]
    fn rect_sphere_holds_everything_the_rect_reaches(
        pos in vec3(), back in unit(), side in unit(), width in 0.1f32..4., ratio in 0f32..4., distance in 0.5f32..20.,
        u in -1f32..1., v in -1f32..1., dir in unit(), t in 0f32..1.,
    ) {
        let across = cross(back, side);
        prop_assume!(across.iter().map(|x| x * x).sum::<f32>() > 1e-4);
        let along = normalize(across);
        let half = along.map(|x| x * width / 2.);
        let up = cross(back, half).map(|x| x * ratio);
        let s = bounding_sphere(&rect_light(pos, back, half, ratio, distance));
        let p: [f32; 3] = std::array::from_fn(|k| pos[k] + half[k] * u + up[k] * v + dir[k] * distance * t);
        prop_assert!(inside(&s, p), "{p:?} outside {s:?}");
    }

    #[test]
    fn tube_sphere_holds_everything_the_tube_reaches(
        pos in vec3(), half in prop::array::uniform3(-2f32..2.), distance in 0.5f32..20.,
        along in -1f32..1., dir in unit(), t in 0f32..1.,
    ) {
        let s = bounding_sphere(&tube_light(pos, half, distance));
        let p: [f32; 3] = std::array::from_fn(|k| pos[k] + half[k] * along + dir[k] * distance * t);
        prop_assert!(inside(&s, p), "{p:?} outside {s:?}");
    }

    #[test]
    fn view_lights_turn_the_tube_with_the_camera(pos in vec3(), half in prop::array::uniform3(-2f32..2.), eye in vec3(), yaw in 0f32..TAU) {
        let view = view_matrix(eye, yaw);
        let mut z = ZBinner::new(4);
        z.update(&tube_light(pos, half, 3.), &view, 0.1, 100.);
        let v = &z.view_lights()[12..15];
        for r in 0..3 {
            let expected = view[r] * half[0] + view[4 + r] * half[1] + view[8 + r] * half[2];
            prop_assert!((v[r] - expected).abs() < 1e-4);
        }
    }
}

proptest! {
    #[test]
    fn spot_sphere_contains_the_whole_cone(
        pos in vec3(), axis in unit(), angle in 0.05f32..1.5, distance in 0.5f32..20.,
        t in 0f32..1., theta_frac in 0f32..1., phi in 0f32..TAU,
    ) {
        let s = bounding_sphere(&spot_light(pos, axis, angle, 0.3, distance));
        // A point at fraction t of the range, inside the cone at polar angle theta.
        let theta = angle * theta_frac;
        let helper = if axis[0].abs() < 0.9 { [1., 0., 0.] } else { [0., 1., 0.] };
        let u = normalize([
            axis[1] * helper[2] - axis[2] * helper[1],
            axis[2] * helper[0] - axis[0] * helper[2],
            axis[0] * helper[1] - axis[1] * helper[0],
        ]);
        let v = [axis[1] * u[2] - axis[2] * u[1], axis[2] * u[0] - axis[0] * u[2], axis[0] * u[1] - axis[1] * u[0]];
        let (st, ct) = theta.sin_cos();
        let (sp, cp) = phi.sin_cos();
        let dir: [f32; 3] = std::array::from_fn(|k| axis[k] * ct + (u[k] * cp + v[k] * sp) * st);
        let p: [f32; 3] = std::array::from_fn(|k| pos[k] + dir[k] * distance * t);
        prop_assert!(inside(&s, p), "{p:?} outside {s:?}");
    }

    #[test]
    fn lights_are_sorted_by_nearest_depth(ls in lights(64), eye in vec3(), yaw in 0f32..TAU) {
        let mut z = ZBinner::new(64);
        z.update(&ls, &view_matrix(eye, yaw), 0.1, 100.);
        let ranges = z.depth_ranges();
        prop_assert!(ranges.windows(2).all(|w| w[0][0] <= w[1][0]));

        let mut seen = z.order().to_vec();
        seen.sort_unstable();
        prop_assert_eq!(seen, (0..(ls.len() / FLOATS_PER_LIGHT) as u32).collect::<Vec<_>>());
    }

    #[test]
    fn depth_range_contains_the_whole_sphere(ls in lights(16), eye in vec3(), yaw in 0f32..TAU, dir in unit(), t in 0f32..1.) {
        let view = view_matrix(eye, yaw);
        let mut z = ZBinner::new(64);
        z.update(&ls, &view, 0.1, 100.);
        for (k, &i) in z.order().iter().enumerate() {
            let s = bounding_sphere(&ls[i as usize * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT]);
            if !s.radius.is_finite() { continue; }
            let p: [f32; 3] = std::array::from_fn(|c| s.center[c] + dir[c] * s.radius * t);
            let d = view_depth(&view, p);
            let [lo, hi] = z.depth_ranges()[k];
            prop_assert!(lo - 1e-3 <= d && d <= hi + 1e-3, "{d} outside [{lo}, {hi}]");
        }
    }

    /// The property fragments rely on: a light that reaches a depth inside
    /// [near, far] is listed by the bin of that depth.
    #[test]
    fn every_bin_lists_every_light_that_reaches_it(ls in lights(64), eye in vec3(), yaw in 0f32..TAU, bins in 1usize..200, t in 0f32..1.) {
        let (near, far) = (0.1, 100.);
        let mut z = ZBinner::new(bins);
        z.update(&ls, &view_matrix(eye, yaw), near, far);
        for (k, &[lo, hi]) in z.depth_ranges().iter().enumerate() {
            let (lo, hi) = (lo.max(near), hi.min(far));
            if lo > hi { continue; }
            let d = lo + (hi - lo) * t;
            let [min, max] = z.bins()[z.bin_of(d)];
            prop_assert!(min as usize <= k && k <= max as usize, "light {k} missing from bin of depth {d}: [{min}, {max}]");
        }
    }

    /// Bins are tight: their bounds are lights that really reach the bin, so
    /// fragments never walk more of the list than needed.
    #[test]
    fn bin_bounds_are_lights_that_reach_the_bin(ls in lights(64), eye in vec3(), yaw in 0f32..TAU, bins in 1usize..200) {
        let (near, far) = (0.1, 100.);
        let mut z = ZBinner::new(bins);
        z.update(&ls, &view_matrix(eye, yaw), near, far);
        let reaches = |k: usize, b: usize| {
            let [lo, hi] = z.depth_ranges()[k];
            let (lo, hi) = (lo.max(near), hi.min(far));
            lo <= hi && z.bin_of(lo) <= b && b <= z.bin_of(hi)
        };
        for (b, &bin) in z.bins().iter().enumerate() {
            if bin == EMPTY_BIN {
                prop_assert!((0..z.order().len()).all(|k| !reaches(k, b)));
            } else {
                prop_assert!(reaches(bin[0] as usize, b) && reaches(bin[1] as usize, b));
            }
        }
    }
}

/// World-to-view matrix (column-major) of a camera at `eye` turned by `yaw`
/// around y, then by `pitch` around its x axis. Returns it with the camera's
/// forward direction in world space.
fn view_matrix_pitched(eye: [f32; 3], yaw: f32, pitch: f32) -> ([f32; 16], [f32; 3]) {
    let (sy, cy) = yaw.sin_cos();
    let (sp, cp) = pitch.sin_cos();
    // Columns of the camera rotation R = Ry(yaw) * Rx(pitch).
    let x = [cy, 0., -sy];
    let y = [sy * sp, cp, cy * sp];
    let z = [sy * cp, -sp, cy * cp];
    let dot = |a: [f32; 3], b: [f32; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    // View = [R^T | -R^T eye], stored column by column.
    let m = [
        x[0],
        y[0],
        z[0],
        0.,
        x[1],
        y[1],
        z[1],
        0.,
        x[2],
        y[2],
        z[2],
        0.,
        -dot(x, eye),
        -dot(y, eye),
        -dot(z, eye),
        1.,
    ];
    (m, [-z[0], -z[1], -z[2]])
}

#[test]
fn wide_spot_sphere_is_tight() {
    let angle = 1.2f32;
    let s = bounding_sphere(&spot_light([0.; 3], [0., -1., 0.], angle, 0.2, 10.));
    assert!((s.radius - 10. * angle.sin()).abs() < 1e-4);
    assert!((s.center[1] + 10. * angle.cos()).abs() < 1e-4);
}

#[test]
fn narrow_spot_sphere_is_tight() {
    let angle = 0.3f32;
    let s = bounding_sphere(&spot_light([0.; 3], [0., -1., 0.], angle, 0.2, 10.));
    let r = 10. / (2. * angle.cos());
    assert!((s.radius - r).abs() < 1e-4);
    assert!((s.center[1] + r).abs() < 1e-4);
}

#[test]
fn light_that_just_touches_near_is_in_the_first_bin() {
    // Centre 4 behind the camera, radius 5: it reaches depth 1 = near exactly.
    let mut z = ZBinner::new(8);
    z.update(&point_light([0., 0., 4.], 5.), &IDENTITY, 1., 100.);
    assert_eq!(z.bins()[0], [0, 0]);
}

proptest! {
    #[test]
    fn view_depth_measures_along_the_view_direction(eye in vec3(), yaw in 0f32..TAU, pitch in -1.5f32..1.5, s in -20f32..20.) {
        let (view, forward) = view_matrix_pitched(eye, yaw, pitch);
        let p: [f32; 3] = std::array::from_fn(|k| eye[k] + forward[k] * s);
        prop_assert!((view_depth(&view, p) - s).abs() < 1e-3);
    }

    /// Bins split [near, far] into equal slices, in order.
    #[test]
    fn bins_are_uniform_slices_of_depth(bins in 1usize..300, k_frac in 0f32..1., near in 0.01f32..5., span in 1f32..500.) {
        let far = near + span;
        let mut z = ZBinner::new(bins);
        z.update(&[], &IDENTITY, near, far);
        let k = ((k_frac * bins as f32) as usize).min(bins - 1);
        let middle = near + span * (k as f32 + 0.5) / bins as f32;
        prop_assert_eq!(z.bin_of(middle), k);
    }
}

proptest! {
    /// View-space lights are the input lights in sorted order, with position
    /// and spot axis moved into the camera frame, and colour, range, decay
    /// and cone term copied as is.
    #[test]
    fn view_lights_are_sorted_lights_in_camera_space(
        ls in lights(32), eye in vec3(), yaw in 0f32..TAU, pitch in -1.5f32..1.5,
    ) {
        let (view, _) = view_matrix_pitched(eye, yaw, pitch);
        let mut z = ZBinner::new(16);
        z.update(&ls, &view, 0.1, 100.);
        let mul = |p: &[f32], w: f32| -> [f32; 3] {
            std::array::from_fn(|r| view[r] * p[0] + view[4 + r] * p[1] + view[8 + r] * p[2] + view[12 + r] * w)
        };
        prop_assert_eq!(z.view_lights().len(), z.order().len() * FLOATS_PER_LIGHT);
        for (&i, v) in z.order().iter().zip(z.view_lights().as_chunks::<FLOATS_PER_LIGHT>().0) {
            let s = &ls[i as usize * FLOATS_PER_LIGHT..][..FLOATS_PER_LIGHT];
            let (pos, axis) = (mul(&s[0..3], 1.), mul(&s[8..11], 0.));
            for k in 0..3 {
                prop_assert!((v[k] - pos[k]).abs() < 1e-3 * (1. + pos[k].abs()));
                prop_assert!((v[8 + k] - axis[k]).abs() < 1e-3 * (1. + axis[k].abs()));
            }
            prop_assert_eq!(&v[3..8], &s[3..8]);
            prop_assert_eq!(v[11], s[11]);
        }
    }
}

#[test]
fn fading_tracks_input_order_and_reverses_without_changing_the_range() {
    let mut z = ZBinner::new(16);
    let mut bright = point_light([0., 0., -5.], 8.);
    bright[4] = 100.;
    let dim = point_light([0., 0., -4.], 8.);
    z.set_fade_frames(4);
    for (limit, expected) in [(2, 1.), (1, 0.75), (1, 0.5), (2, 0.75), (2, 1.)] {
        z.set_limit(limit);
        z.update(&[dim, bright].concat(), &IDENTITY, 0.1, 100.);
        let at = z.order().iter().position(|&i| i == 0).unwrap() * FLOATS_PER_LIGHT;
        assert_eq!(
            &z.view_lights()[at + 3..at + 8],
            &[8., expected, expected, expected, 2.]
        );
    }
    z.set_limit(1);
    for _ in 0..4 {
        z.update(&[dim, bright].concat(), &IDENTITY, 0.1, 100.);
    }
    assert_eq!(z.order(), &[1]);
    z.set_fade_frames(0);
    z.set_limit(2);
    z.update(&[dim, bright].concat(), &IDENTITY, 0.1, 100.);
    assert_eq!(z.order().len(), 2);
}
