import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    ".next-*/**",
    "e2e/.results/**",
    "e2e/.auth/**",
    // Third-party workers copied from node_modules by scripts/copy-ocr-assets.mjs (git-ignored).
    "public/ocr/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    "docs/**",
    "playwright-report/**",
    "test-results/**",
    "src/lib/api/openapi.gen.ts",
  ]),
]);

export default eslintConfig;
