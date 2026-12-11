/**
 * Layer of meshes that only the shadows draw: the shadow cameras see it,
 * other cameras and raycasters do not unless they enable it. Put a simpler
 * stand-in for a heavy caster on it (`mesh.layers.set(SHADOW_LAYER)`, with
 * `castShadow`), and turn `castShadow` off on the mesh it stands in for.
 */
export const SHADOW_LAYER = 31;
