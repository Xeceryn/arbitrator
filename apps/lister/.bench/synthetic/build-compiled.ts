import { aot } from "elysia/plugin/aot/bun";

const started = performance.now();
const result = await Bun.build({
    entrypoints: ["./.bench/synthetic/serve.ts"],
    outdir: "./.bench/synthetic/dist-compiled",
    target: "bun",
    compile: {
        aot: true,
        outfile: "./.bench/synthetic/dist-compiled/synthetic-aot",
    } as any,
    plugins: [aot("./.bench/synthetic/serve.ts", { target: "bun" })],
});
if (!result.success) {
    for (const l of result.logs) console.error(l);
    process.exit(1);
}
console.log(
    JSON.stringify({ buildMs: Math.round(performance.now() - started) }),
);
process.exit(0);
