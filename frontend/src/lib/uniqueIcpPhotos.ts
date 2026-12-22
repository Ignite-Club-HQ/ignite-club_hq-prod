import { sha256Hex } from "@/live/blobStoreProtocol";

// Compare only within the open picker. Never send a file fingerprint to a
// service or use a cross-user content index for private photos.
export async function uniqueIcpPhotos(picked: File[], selected: File[]): Promise<File[]> {
  const buckets = new Map<number, File[]>();
  const hashes = new Map<File, Promise<string>>();
  const fingerprint = (file: File) => {
    let hash = hashes.get(file);
    if (!hash) {
      hash = file.arrayBuffer().then(bytes => sha256Hex(new Uint8Array(bytes)));
      hashes.set(file, hash);
    }
    return hash;
  };
  const keep = (file: File) => {
    const bucket = buckets.get(file.size);
    if (bucket) bucket.push(file);
    else buckets.set(file.size, [file]);
  };
  selected.forEach(keep);
  const unique: File[] = [];
  for (const file of picked) {
    const matches = buckets.get(file.size);
    if (matches) {
      try {
        const hash = await fingerprint(file);
        let duplicate = false;
        for (const prior of matches) {
          if (await fingerprint(prior) === hash) { duplicate = true; break; }
        }
        if (duplicate) continue;
      } catch {
        // Never discard a photo based on its name, length or a failed read.
      }
    }
    keep(file);
    unique.push(file);
  }
  return unique;
}
