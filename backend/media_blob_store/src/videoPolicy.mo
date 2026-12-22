import Array "mo:core/Array";
import Char "mo:core/Char";
import Text "mo:core/Text";

// New uploads only. Canisters see declared metadata; plaintext stays on the device.
module {
  public let refusal = "Video uploads are disabled in ICP mode";
  let extensions = [
    ".mp4", ".mov", ".m4v", ".webm", ".avi", ".mkv", ".qt", ".wmv", ".asf",
    ".3gp", ".3gpp", ".3g2", ".mpeg", ".mpg", ".mpe", ".mpv", ".m2v", ".mts",
    ".m2ts", ".vob", ".ogv", ".flv", ".f4v", ".hevc", ".h264", ".h265",
  ];

  public func isVideo(mime : Text, name : Text) : Bool {
    let mediaType = (mime.split(#char ';').next() ?? "").trim(#predicate(Char.isWhitespace)).toLower();
    if (mediaType.startsWith(#text "video/") or mediaType == "application/mp4" or mediaType == "application/x-matroska") return true;
    let file = name.trimEnd(#predicate(Char.isWhitespace)).toLower();
    extensions.any(func ext = file.endsWith(#text ext))
  };

  public func videoKind(kind : Text) : Bool {
    kind.trim(#predicate(Char.isWhitespace)).toLower() == "video"
  };
}
