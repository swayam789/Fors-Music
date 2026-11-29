import { build } from "esbuild";
import { fileURLToPath } from "url";
const out = "/tmp/fors-music-tests.mjs";
await build({
  entryPoints: [fileURLToPath(new URL("./parsers.test.ts", import.meta.url))], bundle: true, format: "esm", platform: "node", outfile: out,
  plugins: [{ name: "stub-tauri", setup(b) { b.onResolve({ filter: /^@tauri-apps\// }, (a) => ({ path: a.path, namespace: "stub" })); b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: "export const invoke=()=>Promise.reject('no tauri');export const convertFileSrc=(p)=>p;", loader: "js" })); } }],
});
await import(out);
