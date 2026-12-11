use noctil_core::{TileGrid, cone_touches_tile, sphere_touches_tile};
use proptest::prelude::*;
use std::f32::consts::PI;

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

fn normalize(v: [f32; 3]) -> [f32; 3] {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    [v[0] / l, v[1] / l, v[2] / l]
}

fn cross(u: [f32; 3], v: [f32; 3]) -> [f32; 3] {
    [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
    ]
}

/// A unit direction `tilt` away from `axis`, turned by `turn` around it.
fn around(axis: [f32; 3], tilt: f32, turn: f32) -> [f32; 3] {
    let other = if axis[0].abs() < 0.9 {
        [1., 0., 0.]
    } else {
        [0., 1., 0.]
    };
    let u = normalize(cross(axis, other));
    let v = cross(axis, u);
    let (st, ct) = tilt.sin_cos();
    let (sp, cp) = turn.sin_cos();
    std::array::from_fn(|k| axis[k] * ct + (u[k] * cp + v[k] * sp) * st)
}

/// The tile a view-space point in front of the eye is drawn in, if any.
fn tile_of(p: [f32; 3], proj: &[f32; 16], grid: &TileGrid) -> Option<(u32, u32)> {
    let depth = -p[2];
    if depth <= 0. {
        return None;
    }
    let ndc = [
        proj[0] * p[0] / depth - proj[8],
        proj[5] * p[1] / depth - proj[9],
    ];
    let px = (ndc[0] + 1.) / 2. * grid.width as f32;
    let py = (1. - ndc[1]) / 2. * grid.height as f32;
    let inside = px >= 0. && py >= 0. && px < grid.width as f32 && py < grid.height as f32;
    inside.then(|| (px as u32 / grid.tile, py as u32 / grid.tile))
}

fn cone() -> impl Strategy<Value = ([f32; 3], [f32; 3], f32, f32)> {
    (
        prop::array::uniform3(-20f32..20.),
        prop::array::uniform3(-1f32..1.)
            .prop_filter("non-zero", |v| v.iter().map(|x| x * x).sum::<f32>() > 0.01),
        0.05f32..(PI / 2.),
        0.5f32..25.,
    )
        .prop_map(|(apex, axis, angle, range)| (apex, normalize(axis), angle, range))
}

fn grid() -> impl Strategy<Value = TileGrid> {
    (
        16u32..400,
        16u32..400,
        prop::sample::select(vec![8u32, 16, 32, 64]),
    )
        .prop_map(|(width, height, tile)| TileGrid {
            width,
            height,
            tile,
        })
}

#[test]
fn a_cone_pointing_away_from_a_tile_its_sphere_reaches_does_not_touch_it() {
    let proj = perspective(1., 1., [0.; 2]);
    let grid = TileGrid {
        width: 64,
        height: 64,
        tile: 16,
    };
    // To the left of the view, 10 m ahead, reaching 6 m: to the right it
    // lights the left tiles, to the left it lights nothing on screen.
    let apex = [-8., 0., -10.];
    let (sin, cos) = 0.3f32.sin_cos();
    assert!(sphere_touches_tile(apex, 6., &proj, &grid, 0, 1));
    assert!(cone_touches_tile(
        apex,
        [1., 0., 0.],
        cos,
        sin,
        6.,
        &proj,
        &grid,
        0,
        1
    ));
    assert!(!cone_touches_tile(
        apex,
        [-1., 0., 0.],
        cos,
        sin,
        6.,
        &proj,
        &grid,
        0,
        1
    ));
    assert!(!cone_touches_tile(
        apex,
        [0., 1., 0.],
        cos,
        sin,
        6.,
        &proj,
        &grid,
        0,
        1
    ));
}

#[test]
fn a_cone_behind_the_eye_touches_a_tile_only_when_it_points_forward() {
    let proj = perspective(1., 1., [0.; 2]);
    let grid = TileGrid {
        width: 64,
        height: 64,
        tile: 16,
    };
    let (sin, cos) = 0.4f32.sin_cos();
    let apex = [0., 0., 2.];
    assert!(cone_touches_tile(
        apex,
        [0., 0., -1.],
        cos,
        sin,
        10.,
        &proj,
        &grid,
        1,
        1
    ));
    assert!(!cone_touches_tile(
        apex,
        [0., 0., 1.],
        cos,
        sin,
        10.,
        &proj,
        &grid,
        1,
        1
    ));
}

#[test]
fn a_cone_reaches_past_a_side_only_as_far_as_its_nearest_direction_goes() {
    let proj = perspective(1., 1., [0.; 2]);
    let grid = TileGrid {
        width: 48,
        height: 48,
        tile: 16,
    };
    // The left side of the screen, as a plane through the eye: its unit
    // normal pointing into the view, and a direction along it, forwards.
    let n = [proj[0], 0., proj[8] - 1.];
    let len = (n[0] * n[0] + n[2] * n[2]).sqrt();
    let inwards = [n[0] / len, 0., n[2] / len];
    let along = [inwards[2], 0., -inwards[0]];
    assert!(along[2] < 0.);
    // The apex is outside that side by nearly the cone's reach, and the
    // cone points half a radian away from straight in.
    let (range, away) = (6.0f32, 0.5f32);
    let apex: [f32; 3] = std::array::from_fn(|k| along[k] * 10. - inwards[k] * range * 0.99);
    let axis: [f32; 3] = std::array::from_fn(|k| inwards[k] * away.cos() + along[k] * away.sin());
    let touches = |angle: f32| {
        let (sin, cos) = angle.sin_cos();
        cone_touches_tile(apex, axis, cos, sin, range, &proj, &grid, 0, 1)
    };
    // Narrow, its nearest direction is 0.2 rad from straight in: it gets
    // cos(0.2) = 0.98 of its reach closer, short of the side.
    assert!(!touches(0.3));
    // Wide enough to hold the way straight in, it reaches the side.
    assert!(touches(0.55));
    // In between, 0.05 rad from straight in: cos(0.05) of its reach is enough.
    assert!(touches(0.45));
    // Much wider, it still reaches straight in with all of its reach.
    assert!(touches(1.2));
}

proptest! {
    /// What the fragments rely on: the tile of any point the cone lights is
    /// touched by it.
    #[test]
    fn a_cone_touches_the_tile_of_every_point_it_lights(
        (apex, axis, angle, range) in cone(), grid in grid(),
        fov in 0.4f32..2.0, offset in prop::array::uniform2(-0.3f32..0.3),
        tilt in 0f32..1., turn in 0f32..(2. * PI), along in 0f32..1.,
    ) {
        let proj = perspective(fov, grid.width as f32 / grid.height as f32, offset);
        let dir = around(axis, angle * tilt * 0.999, turn);
        let p: [f32; 3] = std::array::from_fn(|k| apex[k] + dir[k] * range * along * 0.999);
        let (sin, cos) = angle.sin_cos();
        if let Some((tx, ty)) = tile_of(p, &proj, &grid) {
            prop_assert!(cone_touches_tile(apex, axis, cos, sin, range, &proj, &grid, tx, ty), "tile ({tx}, {ty}) of {p:?}");
        }
    }

    /// The cone lies inside the sphere of its reach: where it touches a
    /// tile, so does that sphere.
    #[test]
    fn a_cone_touches_no_tile_its_sphere_misses(
        (apex, axis, angle, range) in cone(), grid in grid(), fov in 0.4f32..2.0, pick in (0f32..1., 0f32..1.),
    ) {
        let proj = perspective(fov, grid.width as f32 / grid.height as f32, [0.; 2]);
        let tx = (pick.0 * grid.tiles_x() as f32) as u32 % grid.tiles_x();
        let ty = (pick.1 * grid.tiles_y() as f32) as u32 % grid.tiles_y();
        let (sin, cos) = angle.sin_cos();
        if cone_touches_tile(apex, axis, cos, sin, range, &proj, &grid, tx, ty) {
            prop_assert!(sphere_touches_tile(apex, range, &proj, &grid, tx, ty));
        }
    }

    /// The test is tight plane by plane: a cone whose every point is
    /// clearly outside one side of the tile does not touch it. The points
    /// are sampled on the cone's cap and rim, where it reaches farthest.
    #[test]
    fn a_cone_clearly_outside_a_side_of_the_tile_does_not_touch_it(
        (apex, axis, angle, range) in cone(), grid in grid(), fov in 0.4f32..2.0, pick in (0f32..1., 0f32..1.),
    ) {
        let proj = perspective(fov, grid.width as f32 / grid.height as f32, [0.; 2]);
        let tx = (pick.0 * grid.tiles_x() as f32) as u32 % grid.tiles_x();
        let ty = (pick.1 * grid.tiles_y() as f32) as u32 % grid.tiles_y();
        let ndc_x = |px: u32| (px * grid.tile) as f32 / grid.width as f32 * 2. - 1.;
        let ndc_y = |py: u32| 1. - (py * grid.tile) as f32 / grid.height as f32 * 2.;
        let ray = |a: f32, b: f32| [(a + proj[8]) / proj[0], (b + proj[9]) / proj[5], -1.];
        let (l, r, t, b) = (ndc_x(tx), ndc_x(tx + 1), ndc_y(ty), ndc_y(ty + 1));
        let corners = [ray(l, b), ray(r, b), ray(r, t), ray(l, t)];
        // Inward normals of the four sides, and of the plane through the eye.
        let mut planes: Vec<[f32; 3]> = (0..4).map(|i| normalize(cross(corners[(i + 1) % 4], corners[i]))).collect();
        planes.push([0., 0., -1.]);

        let mut points = vec![apex];
        for i in 0..=24 {
            for j in 0..48 {
                let dir = around(axis, angle * i as f32 / 24., 2. * PI * j as f32 / 48.);
                points.push(std::array::from_fn(|k| apex[k] + dir[k] * range));
            }
        }
        let margin = 0.05 * range + 1e-3 * apex.iter().map(|c| c.abs()).sum::<f32>();
        let outside = planes.iter().any(|n| points.iter().all(|p| n[0] * p[0] + n[1] * p[1] + n[2] * p[2] < -margin));
        let (sin, cos) = angle.sin_cos();
        if outside {
            prop_assert!(!cone_touches_tile(apex, axis, cos, sin, range, &proj, &grid, tx, ty));
        }
    }
}
