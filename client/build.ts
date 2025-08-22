import bunPluginTailwind from "bun-plugin-tailwind";
import { SveltePlugin } from "bun-plugin-svelte";

await Bun.build({
  entrypoints: ["index.html"],
  outdir: "../dist",
  target: "browser",
  sourcemap: true,
  minify: true,
  external: [], // Keep empty for now since we're bundling everything
  plugins: [bunPluginTailwind, SveltePlugin()],
  loader: {
    ".svelte": "tsx"
  },
});
