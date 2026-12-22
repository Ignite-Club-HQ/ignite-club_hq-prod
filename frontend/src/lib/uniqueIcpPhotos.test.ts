import { expect, it, vi } from "vitest";
import { uniqueIcpPhotos } from "./uniqueIcpPhotos";

it("skips only byte-identical photos in this picker, including later selections", async () => {
  const first = new File(["abc"], "photo.jpg");
  const renamed = new File(["abc"], "copy.png");
  const similar = new File(["xyz"], "photo.jpg");
  const result = await uniqueIcpPhotos([first, renamed, similar], []);
  expect(result).toHaveLength(2);
  expect(result[0]).toBe(first);
  expect(result[1]).toBe(similar);
  expect(await uniqueIcpPhotos([renamed], [first])).toHaveLength(0);
  expect(await uniqueIcpPhotos([renamed], [])).toHaveLength(1);
});

it("avoids reads for distinct lengths and keeps uncertain matches", async () => {
  const file = new File(["abc"], "photo.jpg");
  const read = vi.spyOn(file, "arrayBuffer").mockRejectedValue(new Error("unavailable"));
  expect(await uniqueIcpPhotos([file], [new File(["ab"], "photo.jpg")])).toHaveLength(1);
  expect(read).not.toHaveBeenCalled();
  expect(await uniqueIcpPhotos([file], [new File(["abc"], "photo.jpg")])).toHaveLength(1);
});
