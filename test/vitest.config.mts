import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    watch: false,
    // Other import tests write converter allocations to the same backend log.
    fileParallelism: !process.env.XSV_TEST_BACKEND_LOG,
  },
});
