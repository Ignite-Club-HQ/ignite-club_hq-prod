import Map "mo:core/Map";
import Principal "mo:core/Principal";
import Envelope "VetKeysDmEnvelope";

module {
  public type Status = { #Pending; #Sent; #Cancelled; #Reencrypt };
  public type Job = { author : Principal; envelope : Envelope.Envelope; at : Nat64; status : Status };
  public type Reference = { conversation : Text; job_key : Text };
  public type Receipt = { message_id : Text; at : Nat64; status : Status };
  public type Jobs = Map.Map<Text, Map.Map<Text, Job>>;
  public type Due = Map.Map<Nat64, [Reference]>;
  public func prefix(author : Principal) : Text { author.toText() # ":" };
  public func key(author : Principal, message : Text) : Text { prefix(author) # message };
  public func receipt(job : Job) : Receipt { { message_id = job.envelope.message_id; at = job.at; status = job.status } };
}
