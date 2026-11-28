import { aot } from "elysia/plugin/aot/bun";

/**
 * Production bundle with Elysia **ahead-of-time** compilation.
 *
 * `aot()` evaluates `src/index.ts` at build time (the entry exports `app`) and
 * emits precompiled route handlers, so the server does not JIT-compile routes on
 * the first request: lower startup time and lower peak memory. Side effects
 * (listen, scheduler, orchestrator bootstrap) are guarded with `inAotBuild()`.
 *
 * Runs unpatched on `elysia@2.0.0-rc.6`; the three rc.0 AOT-plugin bugs we used
 * to carry a `bun patch` for are fixed upstream (see
 * `docs/elysia-2-migration.md`).
 */
const result = await Bun.build({
    entrypoints: ["./src/index.ts"],
    outdir: "./dist",
    target: "bun",
    plugins: [aot("./src/index.ts", { target: "bun" })],
});

if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
}

console.log(
    result.outputs
        .map((output) => `${output.path} | ${output.type}`)
        .join("\n"),
);
