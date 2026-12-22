/** Applies to new uploads only. Existing media and email-mode pickers keep their readers. */
export const ICP_VIDEO_DISABLED = "Video uploads are disabled in ICP mode. Choose a photo or document instead.";

const videoExtension = /\.(?:mp4|mov|m4v|webm|avi|mkv|qt|wmv|asf|3gp|3gpp|3g2|mpe?g|mpe|mpv|m2v|mts|m2ts|vob|ogv|flv|f4v|hevc|h264|h265)$/i;

export function isIcpVideo(file: { type?: string; name?: string }): boolean {
  const mime = file.type?.split(";")[0].trim().toLowerCase();
  return !!mime?.startsWith("video/") || mime === "application/mp4" || mime === "application/x-matroska"
    || videoExtension.test(file.name?.trim() ?? "");
}

export function assertIcpUploadType(file: { type?: string; name?: string }, mime?: string, path?: string) {
  if (isIcpVideo(file) || isIcpVideo({ type: mime, name: path })) throw new Error(ICP_VIDEO_DISABLED);
}

// The store receives ciphertext. Check common mislabeled video containers on
// the already-read plaintext, without a second file read or sending metadata.
export function assertIcpUploadBytes(bytes: Uint8Array) {
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  const box = header.slice(4, 8);
  const brand = header.slice(8, 12);
  if ((box === "ftyp" && /^(?:iso[m2-9]|mp4[12]|qt {2}|avc1|M4V |3g[p2].|dash|MSNV|F4V )$/.test(brand))
    || (bytes[0] === 0 && (box === "moov" || box === "mdat"))
    || (header.startsWith("RIFF") && brand === "AVI ")
    || header.startsWith("\x1a\x45\xdf\xa3") || header.startsWith("FLV\x01")
    || header.startsWith("\x00\x00\x01\xba") || header.startsWith("\x30\x26\xb2\x75\x8e\x66\xcf\x11")) {
    throw new Error(ICP_VIDEO_DISABLED);
  }
}
