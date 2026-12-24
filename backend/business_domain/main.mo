import Nat64 "mo:core/Nat64";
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

  func admitted(caller : Principal) : async* Text {
    if (not allowed(caller)) throw Error.reject("Unavailable");
    let start = epoch;
    let #Ok(a) = await authority.read_member_admission(caller) else throw Error.reject("Admission required");
    let ?account = a.account else throw Error.reject("Account required");
    if (start != epoch or not allowed(caller) or a.eligibility.subject != caller or
        a.eligibility.decision != #Eligible or account.status != #Active or
        not account.principals.any(func(p) = p == caller)) throw Error.reject("Access denied");
    account.id
  };
  // No club members, contacts or private club fields enter the referral ledger.
  type Target = { name : Text; sport : Text; region : Text; club : Text; existing : Bool; campaign : Text };
  type Details = { amountMinor : Nat; currency : Text; renewal : Text };
  type Link = { token : Text; issued : Int; generation : Nat; sponsor : Text; started : ?(Text, Int) };
  type Receipt = { club : Text; accepted : Int; acquired : Bool };
  type Row = { key : Nat; business : Text; target : Target; details : Details; created : Int;
    link : ?Link; receipt : ?Receipt; archived : Bool; revision : Nat };
  type Summary = { key : Nat; target : Target; details : Details; created : Int; receipt : ?Receipt;
    status : Text; revision : Nat };
  type Change = { #list; #add : {target : Target; details : Details}; #update : Details; #issue; #cancel; #archive };
  type Club = { id : Text; name : Text; is_active : Bool; deleted_at_ms : ?Nat64; created_at_ms : Nat64 };
  type Domain = actor {
    get_club_profile : shared query Text -> async { #Ok : ?Club; #Err : Text };
    list_club_admins : shared query Text -> async [Principal]
  };
  var domains : [Principal] = [];
  var rows : [Row] = [];
  transient let week = 604_800_000_000_000;

  public shared ({caller}) func set_club_domains(ids : [Principal]) : async () {
    if (not caller.isController() or ids.size() > 4 or ids.any(func(p) = p.isAnonymous()))
      throw Error.reject("Invalid configuration");
    domains := ids;
    epoch += 1
  };

  func normal(s : Text) : Text { s.trim(#char ' ').toLower() };
  func validDetails(d : Details) : Bool {
    d.amountMinor <= 100_000_000_000 and d.currency.size() == 3 and
    d.currency.chars().all(func(c) = c >= 'A' and c <= 'Z') and d.renewal.size() <= 10
  };
  func replace(r : Row) {
    rows := rows.map(func(old) = if (old.key == r.key) ({r with revision = r.revision + 1}) else old)
  };
  func active(l : Link, c : Company) : Bool {
    c.verified and l.generation == epoch and l.sponsor == c.profile.name and Time.now() < l.issued + week
  };
  func summary(r : Row, c : Company) : Summary {
    let status = if (r.archived) "Archived" else if (r.receipt != null) "Linked" else switch (r.link) {
      case null "Private";
      case (?l) if (not active(l,c)) "Expired" else if (l.started != null) "Registration started" else "Invited"
    };
    {key=r.key; target=r.target; details=r.details; created=r.created; receipt=r.receipt; status; revision=r.revision}
  };

  public shared ({caller}) func portfolio(business : Text, key : Nat, revision : Nat, change : Change)
    : async { items : [Summary]; token : Text } {
    let user = await* admitted(caller);
    let start = epoch;
    let ?initial = companies.find(func(c) = c.id == business) else throw Error.reject("Unavailable");
    let ?access = project(initial,user) else throw Error.reject("Unavailable");
    if (access.role == "invited" or (change != #list and access.role == "viewer")) throw Error.reject("Unavailable");
    var token = "";
    if (change == #issue) {
      if (not initial.verified or domains.size() == 0) throw Error.reject("Verification and club directory required");
      let ic : actor {raw_rand : shared () -> async Blob} = actor "aaaaa-aa";
      let random = await ic.raw_rand();
      if (random.size() != 32 or start != epoch or (await* admitted(caller)) != user or start != epoch)
        throw Error.reject("Retry");
      for (byte in random.vals()) { token #= (if (byte < 10) "00" else if (byte < 100) "0" else "") # debug_show(byte) }
    };
    let ?c = companies.find(func(x) = x.id == business) else throw Error.reject("Unavailable");
    if (initial.revision != c.revision) throw Error.reject("Refresh");
    switch change {
      case (#list) {};
      case (#add(input)) {
        let t = input.target;
        let owned = rows.filter(func(r) = r.business == business);
        if (owned.size() >= 50 or rows.size() >= 2500 or normal(t.name) == "" or t.name.size() > 160 or
          t.club.size() > 128 or t.sport.size() > 80 or t.region.size() > 100 or t.campaign.size() > 48 or
          not t.campaign.chars().all(func(ch) = ch == '_' or (ch >= '0' and ch <= '9') or
            (ch >= 'A' and ch <= 'Z') or (ch >= 'a' and ch <= 'z')) or
          not validDetails(input.details) or owned.any(func(r) = not r.archived and (
            (t.club != "" and r.target.club == t.club) or
            (normal(r.target.name) == normal(t.name) and normal(r.target.sport) == normal(t.sport) and normal(r.target.region) == normal(t.region)))))
          throw Error.reject("Duplicate, invalid or pilot limit");
        rows := rows.concat([{key=rows.size()+1;business;target=t;details=input.details;created=Time.now();
          link=null;receipt=null;archived=false;revision=1}])
      };
      case _ {
        let ?r = rows.find(func(x) = x.business == business and x.key == key and not x.archived and x.revision == revision)
          else throw Error.reject("Refresh required");
        switch change {
          case (#update(d)) { if (not validDetails(d)) throw Error.reject("Invalid details"); replace({r with details=d}) };
          case (#archive) replace({r with archived=true;link=null});
          case (#cancel) replace({r with link=null});
          case (#issue) {
            if (r.receipt != null) throw Error.reject("Already linked");
            replace({r with link=?{token;issued=Time.now();generation=epoch;sponsor=c.profile.name;started=null}})
          };
          case _ throw Error.reject("Invalid operation")
        }
      }
    };
    {items=rows.filterMap<Row,Summary>(func(r) = if (r.business == business) ?summary(r,c) else null);token}
  };

  func invitation(token : Text) : ?(Row,Link) {
    if (token.size() != 96) return null;
    let ?r = rows.find(func(x) = switch(x.link){case (?l) l.token == token; case null false}) else return null;
    let ?l = r.link else return null;
    let ?c = companies.find(func(x) = x.id == r.business) else return null;
    if (not active(l,c)) return null;
    ?(r,l)
  };

  // Fail closed on unavailable or ambiguous shards. Only the matching principal can consent.
  func adminClub(id : Text, who : Principal) : async* Club {
    var found : ?Club = null;
    for (p in domains.values()) {
      let d : Domain = actor(p.toText());
      let #Ok(result) = await d.get_club_profile(id) else throw Error.reject("Directory unavailable");
      switch result {
        case null {};
        case (?club) {
          if (found != null or club.id != id or not club.is_active or club.deleted_at_ms != null or
            not (await d.list_club_admins(id)).any(func(admin) = admin == who)) throw Error.reject("Club unavailable");
          found := ?club
        }
      }
    };
    let ?club = found else throw Error.reject("Club unavailable");
    club
  };

  public shared ({caller}) func respond(token : Text, action : {#inspect; #start; #accept : Text; #decline : Text})
    : async { sponsor : Text; name : Text; club : Text } {
    let user = await* admitted(caller);
    let ?(r,l) = invitation(token) else throw Error.reject("Invitation unavailable");
    let info = {sponsor=l.sponsor;name=r.target.name;club=r.target.club};
    let id = switch action {
      case (#inspect) return info;
      case (#start) {
        if (r.target.club != "") throw Error.reject("Existing club");
        switch(l.started) {
          case null replace({r with link=?{l with started=?(user,Time.now())}});
          case (?(who,_)) { if (who != user) throw Error.reject("Registration already started") }
        };
        return info
      };
      case (#accept(x)) x;
      case (#decline(x)) x
    };
    if (id == "" or id.size() > 128 or (info.club != "" and info.club != id)) throw Error.reject("Invalid club");
    let club = await* adminClub(id,caller);
    if (normal(club.name) != normal(info.name) or (await* admitted(caller)) != user) throw Error.reject("Club mismatch");
    let ?(current,_) = invitation(token) else throw Error.reject("Invitation unavailable");
    if (r.revision != current.revision) throw Error.reject("Refresh required");
    if (action == #decline(id)) {
      replace({r with link=null;archived=true});
      return info
    };
    let linked = rows.filter(func(x) = switch(x.receipt){case (?v) v.club == id;case null false});
    if (linked.any(func(x) = x.business == r.business and not x.archived)) throw Error.reject("Already linked");
    let ?sponsor = companies.find(func(x) = x.id == r.business) else throw Error.reject("Unavailable");
    let independent = sponsor.owner != user and not sponsor.grants.any(func(g) = g.account == user);
    let acquired = independent and linked.size() == 0 and (switch(l.started) {
      case (?(who,started)) who == user and Nat64.toNat(club.created_at_ms) * 1_000_000 > started;
      case null false
    });
    replace({r with link=null; receipt=?{club=id;accepted=Time.now();acquired}});
    info
  };

  type Attribution = {
    business : Text; campaign : Text; key : Nat; status : Text; existing : Bool;
    created : Int; receipt : ?Receipt
  };
  public shared ({caller}) func referral_report(offset : Nat) : async [Attribution] {
    if (not caller.isController()) throw Error.reject("Controller required");
    rows.filterMap<Row,Attribution>(func(r) {
      if (r.key <= offset or r.key > offset + 50) return null;
      let ?c = companies.find(func(x) = x.id == r.business) else return null;
      ?{business=r.business;campaign=r.target.campaign;key=r.key;status=summary(r,c).status;existing=r.target.existing;created=r.created;receipt=r.receipt}
    })
  };
  // All user reads and writes re-check admission. No await between role checks and mutation.
  public shared ({caller}) func workspace(id : Text, revision : Nat, action : Action) : async {
    account : Text; businesses : [View]; notice : Text
  } {
    let user = await* admitted(caller);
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
            if (not same or p.name != c.profile.name) {
              rows := rows.map(func(r) = if (r.business == id and r.link != null)
                ({r with link=null;revision=r.revision + 1}) else r)
            };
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
