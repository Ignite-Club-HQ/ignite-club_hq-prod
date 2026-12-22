import Policy "../src/videoPolicy";

assert Policy.videoKind(" VIDEO ");
assert not Policy.videoKind("photo");
assert Policy.isVideo(" VIDEO/quicktime; codecs=avc1", "unlabelled");
assert Policy.isVideo("application/mp4; x=1", "photo.jpg");
assert Policy.isVideo("application/x-matroska", "asset");
for (name in ["clip.MP4", "clubs/c/chat/clip.mov", "foo.MkV ", "clip.3gp", "film.webm", "clip.AVI"].values()) {
  assert Policy.isVideo("application/octet-stream", name)
};
assert not Policy.isVideo("image/heic", "clubs/c/video.jpg");
assert not Policy.isVideo("application/pdf", "vault/report.mp4.pdf");
assert not Policy.isVideo("audio/mp4", "audio.m4a");
