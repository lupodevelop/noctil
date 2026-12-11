// @types/three 0.187 types TSL nodes generically and lags the runtime in
// places, so shader-building code works on this loose type.
// biome-ignore lint: deliberate escape hatch for TSL graphs
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type TslNode = any;
