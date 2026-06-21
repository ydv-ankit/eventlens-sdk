import esbuild from "esbuild";

const watch = process.argv.includes("--watch");

const shared = {
  entryPoints: ["src/index.ts"],
  bundle: true,
  platform: "browser",
  target: ["es2018", "chrome70", "firefox70", "safari12"],
  minify: !watch,
};

async function build() {
  // ESM — for bundlers / npm
  await esbuild.build({
    ...shared,
    format: "esm",
    outfile: "dist/eventlens.esm.js",
  });

  // CJS — for Node / older toolchains
  await esbuild.build({
    ...shared,
    format: "cjs",
    outfile: "dist/eventlens.cjs.js",
  });

  // IIFE — for plain <script> tags
  // Uses browser.ts which assigns the class directly to window.EventLens
  await esbuild.build({
    ...shared,
    entryPoints: ["src/browser.ts"],
    format: "iife",
    outfile: "dist/eventlens.iife.js",
  });

  console.log("build complete");
}

if (watch) {
  const ctx = await esbuild.context({
    ...shared,
    entryPoints: ["src/browser.ts"],
    format: "iife",
    outfile: "dist/eventlens.iife.js",
    plugins: [{
      name: "notify",
      setup(build) {
        build.onEnd(() => console.log("rebuilt"));
      },
    }],
  });
  await ctx.watch();
  console.log("watching...");
} else {
  await build();
}
