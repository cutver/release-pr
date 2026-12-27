// Bundled GitHub Action entrypoint compiled by `@vercel/ncc` into `dist/index.js`.

import { runAction } from "#action";
import * as gha from "#gha";

runAction().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  gha.error(message);
  process.exitCode = 1;
});
