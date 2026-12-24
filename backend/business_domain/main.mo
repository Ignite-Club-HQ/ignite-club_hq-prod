import Iter "mo:core/Iter";
import Array "mo:core/Array";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Error "mo:core/Error";
import Nat "mo:core/Nat";

// Standalone, bounded pilot. No club-domain grants, listings or billing authority.
persistent actor class Businesses(identity : Principal, verifier : Principal) {
  type Account = { id : Text; status : { #Active; #Suspended }; principals : [Principal] };
  type Admission = {
    eligibility : { subject : Principal; decision : { #Eligible; #Denied } };
    account : ?Account
  };
  transient let authority : actor {
    read_member_admission : shared Principal -> async { #Ok : Admission; #Err : Text }
  } = actor (Principal.toText(identity));

  public type Profile = { name : Text; contact : Text; region : Text; industry : Text; website : Text };
  public type Role = { #manager; #viewer };
  type Grant = { account : Text; role : Role; pending : Bool };
  type Challenge = { code : Text; expires : Int; tries : Nat; generation : Nat };
  type Company = {
    id : Text; owner : Text; profile : Profile; grants : [Grant];
    challenge : ?Challenge; verified : Bool; revision : Nat
  };
  public type Action = {
    #open; #create : Profile; #edit : Profile; #verify : Text;
    #invite : { account : Text; role : Role }; #remove : Text; #accept; #decline
  };
  public type View = {
    id : Text; name : Text; role : Text; verified : Bool;
    profile : ?Profile; grants : [Grant]; revision : Nat
  };
  var preview : [Principal] = [];
  var enabled = false;
  var companies : [Company] = [];
  var epoch = 0;

  func allowed(p : Principal) : Bool {
    not Principal.isAnonymous(p) and (enabled or preview.any(func(x) = x == p))
  };

  public shared ({caller}) func configure(live : Bool, testers : [Principal]) : async () {
    if (not Principal.isController(caller) or testers.size() > 50) throw Error.reject("Controller required");
    enabled := live;
    preview := testers;
    epoch += 1
  };
  public query func is_live() : async Bool { enabled };
  public shared ({caller}) func can_enter() : async Bool { allowed(caller) };

  func valid(p : Profile) : Bool {
    let parts = Text.split(p.contact, #char '@');
    let ?local = parts.next() else return false;
    let ?domain = parts.next() else return false;
    parts.next() == null and local.size() > 0 and domain.contains(#char '.') and
    p.contact.size() <= 254 and p.contact.chars().all(func(c) = c > ' ' and c < '\u{7f}') and
    Text.trim(p.name, #char ' ').size() > 0 and p.name.size() <= 120 and
    p.region.size() <= 100 and p.industry.size() <= 100 and p.website.size() <= 250 and
    (p.website == "" or p.website.startsWith(#text "https://"))
  };

  func project(c : Company, user : Text) : ?View {
    let owner = c.owner == user;
    let role = if (owner) "owner" else {
      let ?g = c.grants.find(func(x) = x.account == user) else return null;
      if (g.pending) "invited" else if (g.role == #manager) "manager" else "viewer"
    };
    ?{ id = c.id; name = c.profile.name; role; verified = c.verified;
       revision = c.revision; profile = if (role == "invited") null else ?c.profile;
       grants = if (owner) c.grants else [] }
  };

  func save(c : Company) {
    companies := companies.map(func(x) = if (x.id == c.id) ({c with revision = c.revision + 1}) else x)
  };

  // All user reads and writes re-check admission. No await between role checks and mutation.
  public shared ({caller}) func workspace(id : Text, revision : Nat, action : Action) : async {
    account : Text; businesses : [View]; notice : Text
  } {
    if (not allowed(caller)) throw Error.reject("Unavailable");
    let start = epoch;
    let #Ok(a) = await authority.read_member_admission(caller) else throw Error.reject("Admission required");
    let ?account = a.account else throw Error.reject("Account required");
    if (start != epoch or not allowed(caller) or a.eligibility.subject != caller or
        a.eligibility.decision != #Eligible or account.status != #Active or
        not account.principals.any(func(p) = p == caller)) throw Error.reject("Access denied");
    let user = account.id;
    var notice = "";
    switch action {
      case (#open) {};
      case (#create(p)) {
        if (not valid(p) or companies.size() >= 250 or companies.any(func(c) = c.owner == user))
          throw Error.reject("Invalid profile or pilot limit");
        companies := companies.concat([{id = Nat.toText(companies.size() + 1); owner = user;
          profile = p; grants = []; verified = false; challenge = null; revision = 1}])
      };
      case _ {
        let ?c = companies.find(func(x) = x.id == id) else throw Error.reject("Unavailable");
        let ?view = project(c, user) else throw Error.reject("Unavailable");
        if (revision != c.revision) throw Error.reject("Refresh required");
        let owner = user == c.owner;
        switch action {
          case (#edit(p)) {
            if (not valid(p) or (not owner and (view.role != "manager" or p.contact != c.profile.contact)))
              throw Error.reject("Invalid edit");
            let same = p.contact == c.profile.contact;
            save({c with profile = p; verified = same and c.verified; challenge = if (same) c.challenge else null})
          };
          case (#verify(code)) {
            if (not owner) throw Error.reject("Owner required");
            let ?ch = c.challenge else throw Error.reject("Request a code");
            if (ch.generation != epoch or Time.now() >= ch.expires or ch.tries == 0) throw Error.reject("Expired");
            if (ch.code == code) save({c with verified = true; challenge = null})
            else {
              save({c with challenge = ?{ch with tries = ch.tries - 1}});
              notice := "Incorrect code. Ask support for a new code after five attempts."
            }
          };
          case (#invite(g)) {
            if (not owner or not c.verified or g.account == user or g.account.size() == 0 or
              g.account.size() > 128 or c.grants.size() >= 12 or c.grants.any(func(x) = x.account == g.account))
              throw Error.reject("Invalid invitation");
            save({c with grants = c.grants.concat([{g with pending = true}])})
          };
          case (#remove(target)) {
            if (not owner) throw Error.reject("Owner required");
            save({c with grants = c.grants.filter(func(g) = g.account != target)})
          };
          case (#accept) {
            if (view.role != "invited" or not c.verified) throw Error.reject("Invitation unavailable");
            save({c with grants = c.grants.map(func(g) = if (g.account == user) ({g with pending = false}) else g)})
          };
          case (#decline) {
            if (owner) throw Error.reject("Owner cannot leave");
            save({c with grants = c.grants.filter(func(g) = g.account != user)})
          };
          case _ throw Error.reject("Unknown action")
        }
      }
    };
    {account = user; businesses = companies.filterMap<Company, View>(func(c) = project(c,user)); notice}
  };

  // Separate trusted delivery identity. Never expose the challenge to the workspace.
  public shared ({caller}) func issue_code(id : Text, code : Text) : async Text {
    if (Principal.isAnonymous(caller) or caller != verifier or code.size() != 32 or
      not code.chars().all(func(c) = (c >= '0' and c <= '9') or (c >= 'a' and c <= 'f')))
      throw Error.reject("Invalid request");
    let ?c = companies.find(func(x) = x.id == id) else throw Error.reject("Unavailable");
    if (c.verified or (not enabled and preview.size() == 0)) throw Error.reject("Unavailable");
    // Delivery does not change the editable profile revision.
    let challenge = {code; expires = Time.now() + 900_000_000_000; tries = 5; generation = epoch};
    companies := companies.map(func(x) = if (x.id == id) ({x with challenge = ?challenge}) else x);
    c.profile.contact
  }
}
