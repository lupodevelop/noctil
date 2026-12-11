//! Reach and weight of a single packed light.

use crate::transform_point;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Sphere {
    pub center: [f32; 3],
    /// `f32::INFINITY` for lights with unbounded range.
    pub radius: f32,
}

/// Smallest practical sphere holding everything a light can reach: the range
/// sphere for point lights, grown by half the tube for tube lights and by
/// half the diagonal for rect lights, and for spot lights the sphere
/// Three.js uses for a cone of slant length `distance` (centred on the axis).
pub fn bounding_sphere(light: &[f32]) -> Sphere {
    let pos = [light[0], light[1], light[2]];
    let distance = light[3];
    if distance <= 0.0 {
        return Sphere {
            center: pos,
            radius: f32::INFINITY,
        };
    }

    let spot = [light[8], light[9], light[10]];
    let scale = length(spot);
    // A rect light (decay -1) stores its normal in the spot slot, not a cone.
    if scale == 0.0 || light[7] < 0.0 {
        // Every point of a tube or a rect reaches `distance`: half a rect's
        // diagonal is half its width times √(1 + (height / width)²).
        let reach =
            length([light[12], light[13], light[14]]) * (1.0 + light[15] * light[15]).sqrt();
        return Sphere {
            center: pos,
            radius: distance + reach,
        };
    }

    let cone_cos = (light[11] / scale).clamp(0.0, 1.0);
    let angle = cone_cos.acos();
    let (offset, radius) = if angle > std::f32::consts::FRAC_PI_4 {
        (distance * cone_cos, distance * angle.sin())
    } else {
        let r = distance / (2.0 * cone_cos);
        (r, r)
    };
    // The stored direction points away from the cone, so step backwards.
    let center = std::array::from_fn(|k| pos[k] - spot[k] / scale * offset);
    Sphere { center, radius }
}

/// Distance in front of the camera (`-z` in view space) of a world point.
pub fn view_depth(view: &[f32; 16], p: [f32; 3]) -> f32 {
    -(view[2] * p[0] + view[6] * p[1] + view[10] * p[2] + view[14])
}

/// How much a light matters to the view: its luminance times the share of
/// the view its reach covers, `(radius / distance)²` from the camera to the
/// centre of its bounding sphere, 1 once the camera is within its reach.
pub fn importance(light: &[f32], view: &[f32; 16]) -> f32 {
    let luminance = 0.2126 * light[4] + 0.7152 * light[5] + 0.0722 * light[6];
    let s = bounding_sphere(light);
    if s.radius.is_infinite() {
        return luminance;
    }
    let distance = length(transform_point(view, s.center));
    let cover = s.radius / distance.max(s.radius);
    luminance * cover * cover
}

fn length([x, y, z]: [f32; 3]) -> f32 {
    (x * x + y * y + z * z).sqrt()
}
