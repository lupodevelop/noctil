# WebGPU texture views on iPhone 13

On Safari 27.2 (iOS 27.2.1), Bistro lost the device after 4,096 renders
in three runs (87, 127 and 101 seconds), including one without local
lights. Later logs showed iOS killing `com.apple.WebKit.GPU` at 300 MB
(`killing_highwater_process`).

## Reproduce the memory growth

1. Monitor the GPU process ID and physical footprint.
2. Serve [the test](../playground/texture-views.html) over HTTPS. Run
   `/texture-views.html?views=1`, then `?views=256`, then `?views=1`.
3. Keep the tab visible. Match UTC timestamps to process samples.

Each empty pass binds 256 groups sharing one 1×1 texture.
Only the view count changes. Groups and views are prebuilt.
The queue drains every eight submissions.

Approximate MiB by submission count, same process. Values use the median
where three samples were available.

| Sampled views | 2,048 | 4,096 | 8,192 |
| --- | ---: | ---: | ---: |
| 1 | 57 | 59 | 60 |
| 256 | 81 | 92 | 124 |
| 1 again | 124 | 124 | 125 |

Memory grew with distinct views and stayed high in the final control.
How much this explains in Bistro remains unknown.

## Bistro cross-check

With a fixed camera, `/bistro.html?mobile=1&mode=none&dpr=1.5` lost the
device after 2,064 renders (309,170 KB). After a GPU process restart,
the scene completed 4,700 renders.

| Renders | 258 | 1,987 | 2,131 | 4,135 |
|---|---:|---:|---:|---:|
| MiB | 181 | 204 | 228 | 275 |
