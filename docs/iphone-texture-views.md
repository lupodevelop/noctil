# WebGPU texture views on iPhone 13

Safari 27.2 on iOS 27.2.1 lost the WebGPU device in the mobile Bistro
scene after 4,096 renders in three runs (87, 127 and 101 seconds).
The third run used `mode=none` with no local lights. The device reported
`destroyed`. In follow-up tests the iOS kernel logged
`killing_highwater_process` for `com.apple.WebKit.GPU` at its 300 MB
memory limit. The number of renders before a loss varies with the
memory already in use.

## Reproduce the memory growth

Serve [texture-views.html](../playground/texture-views.html) over HTTPS.
The page also runs from the playground dev server. It uses WebGPU directly
and needs no model, library, shader or draw call.

1. Monitor the physical footprint of `com.apple.WebKit.GPU` on the phone.
   Record the process ID so a restart is obvious.
2. Open `/texture-views.html?views=1`, then `?views=256`, then `?views=1`
   again. Let each run finish in the foreground. Match the UTC times on
   the page to the samples from the process monitor.
3. Compare growth within each run. Each submission sets 256 bind groups
   in one empty render pass. The groups share one sampled 1×1 texture.
   Only the number of views of that texture changes. All views and groups
   are created before the loop. The queue drains every eight submissions.

Approximate physical footprint in MiB in one process, sampled during the
pauses at each submission count (median where three samples were available).

| Sampled views | 2,048 | 4,096 | 8,192 |
| --- | ---: | ---: | ---: |
| 1 | 57 | 59 | 60 |
| 256 | 81 | 92 | 124 |
| 1 again | 124 | 124 | 125 |

The growth follows repeated binding of distinct texture views. The extra
memory was still present during the last control run. This isolates a
trigger in Safari's WebGPU path. It does not identify the internal
allocation or establish how much of Bistro's total footprint it explains.

## Bistro cross-check

After these three runs, `/bistro.html?mobile=1&mode=none&dpr=1.5`
lost the device after 2,064 renders. The kernel reported 309,170 KB
for the same GPU process. After iOS restarted that process, the same
scene completed a 4,700-render check. Its footprint rose from about
181 MiB at 258 renders to 204 MiB at 1,987, 228 MiB at 2,131 and
275 MiB at 4,135. The camera stayed still throughout.
