import bunPluginTailwind from "bun-plugin-tailwind";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "../dist",
  target: "browser",
  sourcemap: true,
  minify: true,
  external: [], // Keep empty for now since we're bundling everything
  plugins: [bunPluginTailwind],
  loader: {
    ".tsx": "tsx",
    ".ts": "ts"
  },
});
