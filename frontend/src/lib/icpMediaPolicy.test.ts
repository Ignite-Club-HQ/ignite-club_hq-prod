import { expect, it } from "vitest";
import { assertIcpUploadBytes, assertIcpUploadType, ICP_VIDEO_DISABLED } from "./icpMediaPolicy";

it.each([
  ["clip.MOV ", ""], ["file.jpg", " VIDEO/MP4; codecs=avc1"],
  ["clip.3gp", "image/png"], ["file", "application/x-matroska"],
])("blocks a video declared by name or MIME (%s, %s)", (name, type) => {
  expect(() => assertIcpUploadType({ name, type })).toThrow(ICP_VIDEO_DISABLED);
});

it.each(["\0\0\0\x18ftypisom", "\0\0\0\x18ftypqt  ", "RIFF0000AVI ", "\x1a\x45\xdf\xa3", "FLV\x01"])(
  "detects renamed video container %s", header => {
    const bytes = Uint8Array.from(header, char => char.charCodeAt(0));
    expect(() => assertIcpUploadBytes(bytes)).toThrow(ICP_VIDEO_DISABLED);
  });

it.each(["0000ftypheic", "0000ftypavif", "0000ftypM4A ", "RIFF0000WEBP", "%PDF-1.4", "data moov", "textmdat"])(
  "leaves non-video data alone (%s)", header => {
    expect(() => assertIcpUploadBytes(new TextEncoder().encode(header))).not.toThrow();
  });
