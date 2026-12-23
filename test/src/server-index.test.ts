import type { BlockData, platforma } from "@platforma-open/milaboratories.xsv-import.model";
import { createPlDataTableStateV2 } from "@platforma-sdk/model";
import { blockTest } from "@platforma-sdk/test";
import { deepStrictEqual, ok } from "node:assert";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { XsvImportBlockPointer } from "this-block";

// Run on an isolated local backend with "library" mounted at XSV_TEST_LIBRARY.
// The runner records the actual converter allocation in its JSON platforma.log.
const library = process.env.XSV_TEST_LIBRARY;
const log = process.env.XSV_TEST_BACKEND_LOG;
blockTest.skipIf(!library || !log)(
  "imports a server-indexed TSV above the converter memory threshold",
  { timeout: 300000 },
  async ({ rawPrj, helpers, ml }) => {
    ok(library && log);
    const start = (await stat(log)).size;
    const filename = `xsv-${randomUUID()}.tsv`;
    const payload = encodeURIComponent(JSON.stringify({ storageId: "library", path: filename }));
    const item = <T>(payload: T) => ({
      id: randomUUID(),
      disabled: false,
      expanded: false,
      payload,
    });
    const data: BlockData = {
      fileHandle: `index://index/${payload}`,
      spec: {
        axes: [item({ column: "id", spec: { name: "test/id", type: "String" as const } })],
        columns: [
          item({ column: "count", spec: { name: "test/count", valueType: "Long" as const } }),
        ],
        storageFormat: "Binary",
        partitionKeyLength: 0,
      },
      tableState: createPlDataTableStateV2(),
    };

    // The index handle deliberately contains no size. Padding puts 20× file bytes above 512 MiB.
    const padding = randomUUID().padEnd(4096, "x");
    const rows = Array.from({ length: 7000 }, (_, i) => `k${i}\t${i}\t${padding}\n`);
    const fixture = join(library, filename);
    await writeFile(fixture, "id\tcount\tpadding\n" + rows.join(""), { flag: "wx" });
    try {
      const id = await rawPrj.addBlock("CSV/TSV Import", XsvImportBlockPointer);
      await rawPrj.mutateBlockStorage(id, { operation: "update-block-data", value: data });
      await rawPrj.runBlock(id);
      const state = await helpers.awaitBlockDoneAndGetStableBlockState<typeof platforma>(
        id,
        270000,
      );
      const table = state.outputs.filePFrame;
      ok(table.ok && table.value?.fullTableHandle);
      const [keys, values] = await ml.driverKit.pFrameDriver.getData(
        table.value.fullTableHandle,
        [0, 1],
      );
      deepStrictEqual(keys.data.length, rows.length);
      const seen = new Set<string>();
      for (let row = 0; row < rows.length; row++) {
        seen.add(String(keys.data[row]));
        deepStrictEqual(String(keys.data[row]), `k${values.data[row]}`);
      }
      deepStrictEqual(seen.size, rows.length);
      const bytes = (await stat(fixture)).size;
      ok(bytes * 20 > 512 * 2 ** 20);
      const allocations = [];
      const end = (await stat(log)).size - 1;
      for await (const line of createInterface({ input: createReadStream(log, { start, end }) })) {
        if (!line.includes("pfconv")) continue;
        const event = JSON.parse(line);
        if (event.cmdName?.endsWith("/pfconv") && event.cmdAndArgs[1] === "importCsv") {
          allocations.push(event.runSpec.AllocationOverrides.ram);
        }
      }
      deepStrictEqual(allocations, [bytes * 20]);
    } finally {
      await unlink(fixture);
    }
  },
);
