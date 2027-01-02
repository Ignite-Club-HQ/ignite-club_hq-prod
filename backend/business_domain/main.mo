import Timer "mo:core/Timer";
import Runtime "mo:core/Runtime";
import Blob "mo:core/Blob";
import Nat8 "mo:core/Nat8";
import Nat64 "mo:core/Nat64";
import Iter "mo:core/Iter";
import Array "mo:core/Array";
import Principal "mo:core/Principal";
import Text "mo:core/Text";
import Time "mo:core/Time";
import Error "mo:core/Error";
import Nat "mo:core/Nat";

// Standalone, bounded pilot. No club-domain grants, listings or billing authority.
persistent actor class Businesses(identity : Principal, verifier : Principal) = self {
  transient let pinned = Principal.toText(Principal.fromActor(self)) == "cqb7g-hyaaa-aaac5-aaera-cai";
  transient let prodClubs = [Principal.fromText("fndr2-iyaaa-aaac5-aaeda-cai"), Principal.fromText("ggvhz-oaaaa-aaac5-aaejq-cai")];
  transient let prodIdentity = Principal.fromText("fyeax-jqaaa-aaac5-aaeaq-cai");
  transient let devOnly = identity == Principal.fromText("h5lly-yyaaa-aaac5-aadqq-cai");
  transient let devClubs = [Principal.fromText("him2v-zqaaa-aaac5-aadta-cai"), Principal.fromText("ed2mw-7iaaa-aaac5-aadzq-cai")];
  assert not pinned or identity == prodIdentity;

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
    #open; #create : Profile; #edit : Profile; #request_code; #verify : Text;
    #invite : { account : Text; role : Role }; #remove : Text; #accept; #decline
  };
  public type View = {
    id : Text; name : Text; role : Text; verified : Bool;
    profile : ?Profile; grants : [Grant]; revision : Nat
  };
  var preview : [Principal] = [];
  // Only a random capability crosses the HTTPS proxy. Neither the workspace nor
  // the HTTP response receives this ticket. Only one is valid per business.
  transient let devRelay = devOnly and Principal.toText(Principal.fromActor(self)) == "cxazs-kaaaa-aaac5-aaerq-cai"
    and Runtime.envVar<system>("IGNITE_DEV_CONTACT_RELAY") == ?"1";
  transient let pushMail = pinned or devRelay;
  func relayReady() : Bool {
    if (devRelay) not production and (trialOpen() or preview.size() > 0 or (switch testSubject {
      case null false;
      case (?p) testing(Principal.fromText(p))
    })) else production and businessOpen()
  };
  type Dispatch = { id : Text; ticket : Text; until : Int; generation : Nat };
  transient var dispatches : [Dispatch] = [];
  transient let digits = ['0','1','2','3','4','5','6','7','8','9','a','b','c','d','e','f'];
  func hex(bytes : [Nat8]) : Text {
    var result = "";
    for (b in bytes.vals()) {
      let n = Nat8.toNat(b);
      result #= Text.fromChar(digits[n / 16]) # Text.fromChar(digits[n % 16])
    };
    result
  };
  public query func contact_delivery(ticket : Text) : async ?{id:Text; address:Text; code:Text} {
    if (not pushMail or not relayReady() or ticket.size() != 32) return null;
    let ?d = dispatches.find(func(x) = x.ticket == ticket and x.generation == epoch and Time.now() < x.until) else return null;
    let ?c = companies.find(func(x) = x.id == d.id) else return null;
    let ?ch = c.challenge else return null;
    if (c.verified or ch.generation != epoch or ch.tries == 0 or Time.now() >= ch.expires) return null;
    ?{id=d.id; address=c.profile.contact; code=ch.code}
  };
  type ProxyArgs = {canister_id:Principal; method:Text; args:Blob; cycles:Nat};
  type ProxyResult = {#Ok:{result:Blob}; #Err:Any};
  transient let relay : actor {proxy : shared ProxyArgs -> async ProxyResult} = actor "ynolw-eyaaa-aaaaj-qspkq-cai";
  // Dev OpenCloud supports direct non-replicated HTTPS outcalls.
  transient let devHttp : actor {
    http_request : shared {
      url:Text; method:{#post}; headers:[{name:Text;value:Text}]; body:?Blob;
      max_response_bytes:?Nat64; is_replicated:?Bool; transform:Null
    } -> async {status:Nat}
  } = actor "aaaaa-aa";
  func sendTicket(ticket : Text) : async* Bool {
    let request = {
      url=if (devRelay) "https://ecsdwrarzfexssxtrymj.supabase.co/functions/v1/ignite-dev-business-contact" else "https://yabcfiuntwqjwvschnji.supabase.co/functions/v1/ignite-marketplace/contact";
      method=#post; headers=[{name="Content-Type";value="text/plain"}];
      body=?Text.encodeUtf8(ticket); max_response_bytes=?(4096 : Nat64);
      is_replicated=?false; transform=null
    };
    try {
      if (devRelay) return (await devHttp.http_request(request)).status == 204;
      let args = to_candid(request);
      let #Ok(response) = await relay.proxy({canister_id=Principal.fromText("aaaaa-aa");
        method="http_request"; args; cycles=4_000_000_000}) else return false;
      let ?reply : ?{status:Nat} = from_candid(response.result) else return false;
      reply.status == 204
    } catch _ { false }
  };

  var enabled = false;
  // Stage 1 is intentionally transient. Upgrades always close registration.
  transient var acquisition = false;
  func businessOpen() : Bool { enabled or acquisition };
  public query func registration_only() : async Bool { acquisition };
  public shared ({caller}) func start_registration() : async () {
    if (not caller.isController() or not production or not pushMail or enabled or acquisition or
        preview.size() != 0 or domains.size() == 0 or orders.size() != 0 or listings.size() != 0)
      throw Error.reject("Closed production pilot required");
    everConfigured := true;
    acquisition := true;
    epoch += 1
  };
  // One-way commissioning on a fresh ledger, separate from the public access switch.
  var production = false;
  var productionWorker : ?Principal = null;
  // Preserve the original installation argument across upgrades until explicitly rotated.
  var mailOverride : ?Principal = null;
  func mailWorker() : Principal {
    switch mailOverride { case null verifier; case (?p) p }
  };

  public shared ({caller}) func rotate_mail_worker(service : Principal) : async () {
    if (pushMail or not caller.isController() or enabled or preview.size() != 0)
      throw Error.reject("Paused controller operation required");
    if (service.isAnonymous() or service.isController() or service == identity or
        ?service == productionWorker or ?service == sandboxWorker)
      throw Error.reject("Dedicated mail worker required");
    mailOverride := ?service;
    epoch += 1
  };
  var everConfigured = false;
  var companies : [Company] = [];
  var epoch = 0;

  // Controller-supplied, short-lived Dev smoke test. No roles or payment access granted.
  transient let testSubject = if (devOnly and Principal.toText(Principal.fromActor(self)) == "cxazs-kaaaa-aaac5-aaerq-cai") Runtime.envVar<system>("IGNITE_DEV_PREVIEW_SUBJECT") else null;
  transient let testEnd = switch (Runtime.envVar<system>("IGNITE_DEV_PREVIEW_END_NS")) {
    case (?s) { switch (Nat.fromText(s)) { case (?n) n; case null 0 } };
    case null 0
  };
  func testing(p : Principal) : Bool {
    not everConfigured and not production and not p.isAnonymous() and testSubject == ?p.toText() and
      Time.now() < testEnd and testEnd <= Time.now() + 86_400_000_000_000
  };
  // Separate from staff preview and marketplace payment permissions.
  type Pass = { id : Nat; email : Text; token : Text; subject : ?Principal; expires : Int };
  var passes : [Pass] = [];
  var passSerial = 0;
  transient let trialEnd = switch (Runtime.envVar<system>("IGNITE_DEV_SPONSOR_END_NS")) {
    case (?s) { switch (Nat.fromText(s)) { case (?n) n; case null 0 } };
    case null 0
  };
  func trialOpen() : Bool {
    devRelay and not production and not everConfigured and testSubject != null and
      Time.now() < trialEnd and trialEnd <= Time.now() + 7 * 86_400_000_000_000
  };
  func organiser(p : Principal) : Bool {
    trialOpen() and not p.isAnonymous() and testSubject == ?p.toText()
  };
  func guest(p : Principal) : ?Pass {
    if (not trialOpen() or p.isAnonymous()) return null;
    passes.find(func(x) = x.subject == ?p and Time.now() < x.expires)
  };
  func sponsorAllowed(p : Principal) : Bool {
    allowed(p) or organiser(p) or guest(p) != null
  };
  public shared ({caller}) func trial_access(token : Text) : async Text {
    if (organiser(caller)) return "organiser";
    if (guest(caller) != null) return "guest";
    if (not trialOpen() or caller.isAnonymous() or allowed(caller) or token.size() != 64)
      throw Error.reject("Invitation required");
    let ?entry = passes.find(func(x) = x.subject == null and x.token == token and Time.now() < x.expires)
      else throw Error.reject("Invitation unavailable");
    passes := passes.map(func(x) = if (x.id == entry.id) ({x with subject=?caller;token=""}) else x);
    "guest"
  };
  type PassInfo = { id : Nat; email : Text; used : Bool; expires : Int };
  public shared ({caller}) func trial_manage(action : {#list; #issue : Text; #revoke : Nat}) : async {
    entries : [PassInfo]; token : Text; closes : Int
  } {
    if (not organiser(caller)) throw Error.reject("Unavailable");
    var token = "";
    switch action {
      case (#issue(email)) {
        if (not valid({name="Trial";contact=email;industry="";region="";website=""})) throw Error.reject("Invalid email");
        let ic : actor {raw_rand : shared () -> async Blob} = actor "aaaaa-aa";
        let bytes = await ic.raw_rand();
        if (not organiser(caller) or bytes.size() != 32 or passes.size() >= 10 or
          passes.any(func(x) = normal(x.email) == normal(email) and x.expires > Time.now()))
          throw Error.reject("Duplicate or full");
        token := hex(bytes.toArray());
        passSerial += 1;
        passes := passes.concat([{id=passSerial;email;token;subject=null;expires=trialEnd}])
      };
      case (#revoke(id)) { passes := passes.filter(func(x) = x.id != id) };
      case (#list) {}
    };
    {token; closes=trialEnd; entries=passes.map<Pass,PassInfo>(func(x) = {
      id=x.id; email=x.email; used=x.subject != null; expires=x.expires
    })}
  };
  func allowed(p : Principal) : Bool {
    not Principal.isAnonymous(p) and (businessOpen() or testing(p) or preview.any(func(x) = x == p))
  };

  public shared ({caller}) func configure(live : Bool, testers : [Principal]) : async () {
    if (not Principal.isController(caller) or testers.size() > 50) throw Error.reject("Controller required");
    if (testers.any(func(t) = t.isAnonymous() or t == mailWorker() or ?t == sandboxWorker))
      throw Error.reject("Separate tester identity required");
    if (devOnly and live) throw Error.reject("Preview only");
    if (pinned and (testers.size() > 0 or (live and (not production or not pushMail))))
      throw Error.reject("Production services required");
    if (production and (testers.size() != 0 or (live and (productionWorker == null or domains.size() == 0))))
      throw Error.reject("Production configuration incomplete");
    everConfigured := true;
    if (acquisition and live) throw Error.reject("Pause registration first");
    acquisition := false;
    enabled := live;
    preview := testers;
    epoch += 1
  };
  public query func is_live() : async Bool { enabled };
  public shared ({caller}) func can_enter() : async Bool { sponsorAllowed(caller) };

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
    await* sponsorAdmission(caller)
  };
  func sponsorAdmission(caller : Principal) : async* Text {
    if (not sponsorAllowed(caller)) throw Error.reject("Unavailable");
    let start = epoch;
    let #Ok(a) = await authority.read_member_admission(caller) else throw Error.reject("Admission required");
    let ?account = a.account else throw Error.reject("Account required");
    if (start != epoch or not sponsorAllowed(caller) or a.eligibility.subject != caller or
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
  type Subscription = { club_id : Text; plan : Text; is_pro : Bool; is_pro_football : Bool;
    admin_pro_override : Bool; admin_pro_football_override : Bool };
  type Domain = actor {
    get_club_subscription : shared query Text -> async { #Ok : ?Subscription; #Err : Text };
    get_club_profile : shared query Text -> async { #Ok : ?Club; #Err : Text };
    list_club_admins : shared query Text -> async [Principal]
  };
  var domains : [Principal] = if (pinned) prodClubs else if (devOnly) devClubs else [];
  system func postupgrade() {
    if (pinned) {
      assert identity == prodIdentity;
      domains := prodClubs;
      enabled := false;
      preview := [];
      epoch += 1
    }
  };
  public query func deployment_status() : async { clubs:[Principal]; identityService:Principal; mailConfigured:Bool } {
    {clubs=domains;identityService=identity;mailConfigured=(if (devRelay) relayReady() else pushMail) or not mailWorker().isAnonymous()}
  };
  var rows : [Row] = [];
  transient let week = 604_800_000_000_000;

  public shared ({caller}) func set_club_domains(ids : [Principal]) : async () {
    if (not caller.isController() or ids.size() > 4 or ids.any(func(p) = p.isAnonymous()))
      throw Error.reject("Invalid configuration");
    if (devOnly and ids != devClubs) throw Error.reject("Pinned Dev clubs");
    if (pinned and ids != prodClubs) throw Error.reject("Pinned production clubs");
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
    let user = await* sponsorAdmission(caller);
    let start = epoch;
    let ?initial = companies.find(func(c) = c.id == business) else throw Error.reject("Unavailable");
    if (guest(caller) != null and (not initial.verified or initial.owner != user or change == #issue))
      throw Error.reject("Private trial only");
    let ?access = project(initial,user) else throw Error.reject("Unavailable");
    if (access.role == "invited" or (change != #list and access.role == "viewer")) throw Error.reject("Unavailable");
    var token = "";
    if (change == #issue) {
      if (not initial.verified or domains.size() == 0) throw Error.reject("Verification and club directory required");
      let ic : actor {raw_rand : shared () -> async Blob} = actor "aaaaa-aa";
      let random = await ic.raw_rand();
      if (random.size() != 32 or start != epoch or (await* sponsorAdmission(caller)) != user or start != epoch)
        throw Error.reject("Retry");
      for (byte in random.vals()) { token #= (if (byte < 10) "00" else if (byte < 100) "0" else "") # debug_show(byte) }
    };
    let ?c = companies.find(func(x) = x.id == business) else throw Error.reject("Unavailable");
    if (initial.revision != c.revision) throw Error.reject("Refresh");
    switch change {
      case (#list) {};
      case (#add(input)) {
        let t = switch(sources.find(func(pair) = pair.0 == business)) {
          case (?pair) ({input.target with campaign=pair.1});
          case null input.target
        };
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
  type Preferences = { budgetMinor : ?Nat; sport : Text; region : Text; objective : Text; revision : Nat };
  var filters : [(Text, Preferences)] = [];
  var sources : [(Text, Text)] = [];
  public shared ({caller}) func sponsor_preferences(id : Text, update : ?Preferences) : async Preferences {
    let user = await* sponsorAdmission(caller);
    let ?c = companies.find(func(x) = x.id == id and x.owner == user) else throw Error.reject("Unavailable");
    if (guest(caller) != null and not c.verified) throw Error.reject("Verify first");
    let old : Preferences = switch (filters.find(func(pair) = pair.0 == c.id)) {
      case (?pair) pair.1;
      case null ({ budgetMinor=null; sport=""; region=""; objective=""; revision=0 })
    };
    let ?change = update else return old;
    if (change.revision != old.revision or change.sport.size() > 80 or change.region.size() > 100 or
        change.objective.size() > 80 or (switch(change.budgetMinor) { case (?n) n > 100_000_000; case null false }))
      throw Error.reject("Invalid or stale preferences");
    let next = { change with revision = old.revision + 1 };
    filters := filters.filter(func(pair) = pair.0 != id).concat([(id, next)]);
    next
  };

  type Workspace = { account : Text; businesses : [View]; notice : Text };
  public shared ({caller}) func register_sponsor(p : Profile, source : Text) : async Workspace {
    if (source != "meta_local" and source != "google_local" and source != "chatgpt_local" and source != "pilot")
      throw Error.reject("Unknown campaign");
    await* operate(caller, "", 0, #create(p), source)
  };

  // All user reads and writes re-check admission. No await between role checks and mutation.
  public shared ({caller}) func workspace(id : Text, revision : Nat, action : Action) : async Workspace {
    await* operate(caller, id, revision, action, "")
  };
  func operate(caller : Principal, id : Text, revision : Nat, action : Action, source : Text) : async* Workspace {
    let user = await* sponsorAdmission(caller);
    let trial = guest(caller);
    switch trial {
      case (?pass) {
        switch action {
          case (#open) {};
          case (#create(p) or #edit(p)) {
            if (p.contact != pass.email) throw Error.reject("Use invited address")
          };
          case (#request_code or #verify(_)) {};
          case _ throw Error.reject("Private trial only")
        };
        if (id != "" and not companies.any(func(c) = c.id == id and c.owner == user and c.profile.contact == pass.email))
          throw Error.reject("Unavailable")
      };
      case null {}
    };
    var notice = "";
    switch action {
      case (#open) {};
      case (#create(p)) {
        if (not valid(p) or companies.size() >= 250 or companies.any(func(c) = c.owner == user))
          throw Error.reject("Invalid profile or pilot limit");
        let key = Nat.toText(companies.size() + 1);
        if (source != "") sources := sources.concat([(key,source)]);
        companies := companies.concat([{id = key; owner = user;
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
            if (not same) consume(id);
            if (not same or p.name != c.profile.name or p.industry != c.profile.industry) {
              approvedBrands := approvedBrands.filter(func(b) = b.id != id);
              rows := rows.map(func(r) = if (r.business == id and r.link != null)
                ({r with link=null;revision=r.revision + 1}) else r)
            };
            save({c with profile = p; verified = same and c.verified; challenge = if (same) c.challenge else null})
          };
          case (#request_code) {
            if (not owner or c.verified or (if (pushMail) not relayReady() else mailWorker().isAnonymous())) throw Error.reject("Unavailable");
            let now = Time.now();
            if (mail.any(func(m) = m.id == id and now < m.at + 300_000_000_000))
              throw Error.reject("Wait five minutes before requesting another code");
            mail := mail.filter(func(m) = m.id != id).concat([{id; at=now; generation=epoch; pending=true}]);
            if (pushMail) {
              let generation = epoch;
              let ic : actor {raw_rand : shared () -> async Blob} = actor "aaaaa-aa";
              let bytes = Blob.toArray(await ic.raw_rand());
              if (bytes.size() != 32 or (await* sponsorAdmission(caller)) != user or generation != epoch or
                  Time.now() >= now + 60_000_000_000 or not mail.any(func(m) = m.id == id and m.at == now and waiting(m)))
                throw Error.reject("Request expired");
              let ?current = companies.find(func(x) = x.id == id) else throw Error.reject("Unavailable");
              if (current.revision != revision or current.owner != user or current.verified or current.profile.contact != c.profile.contact)
                throw Error.reject("Refresh required");
              consume(id);
              let ticket = hex(Array.tabulate<Nat8>(16,func(i) = bytes[i]));
              let code = hex(Array.tabulate<Nat8>(16,func(i) = bytes[16+i]));
              let challenge : Challenge = {code; expires=Time.now()+900_000_000_000; tries=5; generation};
              companies := companies.map(func(x) = if (x.id == id) ({x with challenge=?challenge}) else x);
              dispatches := dispatches.filter(func(d) = d.id != id and d.until > Time.now()).concat(
                [{id;ticket;until=Time.now()+90_000_000_000;generation}]);
              let accepted = await* sendTicket(ticket);
              dispatches := dispatches.filter(func(d) = d.ticket != ticket);
              if ((await* sponsorAdmission(caller)) != user or generation != epoch) throw Error.reject("Refresh required");
              notice := if (accepted) "Verification email accepted for delivery."
                else "Delivery unconfirmed. Check your inbox and retry after five minutes."
            } else notice := "Verification requested. Allow a few minutes for delivery."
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
    {account = user; businesses = companies.filterMap<Company, View>(func(c) = if (trial != null and c.owner != user) null else project(c,user)); notice}
  };

  type Mail = {id:Text; at:Int; generation:Nat; pending:Bool};
  var mail : [Mail] = [];
  func consume(id:Text) {
    mail := mail.map(func(m) = if (m.id == id) ({m with pending=false}) else m)
  };
  func waiting(m:Mail):Bool {
    m.pending and m.generation == epoch and Time.now() < m.at + 900_000_000_000
  };
  public shared ({caller}) func pending_codes() : async [Text] {
    if (pushMail or caller.isAnonymous() or caller != mailWorker() or (if (production) not enabled else preview.size() == 0)) throw Error.reject("Unavailable");
    mail.filter(waiting).map(func(m) = m.id)
  };

  // Separate trusted delivery identity. Never expose the challenge to the workspace.
  public shared ({caller}) func issue_code(id : Text, code : Text) : async Text {
    if (pushMail or Principal.isAnonymous(caller) or caller != mailWorker() or code.size() != 32 or
      not code.chars().all(func(c) = (c >= '0' and c <= '9') or (c >= 'a' and c <= 'f')))
      throw Error.reject("Invalid request");
    let ?c = companies.find(func(x) = x.id == id) else throw Error.reject("Unavailable");
    if (c.verified or (if (production) not enabled else preview.size() == 0)) throw Error.reject("Unavailable");
    if (not mail.any(func(m) = m.id == id and waiting(m))) throw Error.reject("No pending request");
    consume(id);
    // Delivery does not change the editable profile revision.
    let challenge = {code; expires = Time.now() + 900_000_000_000; tries = 5; generation = epoch};
    companies := companies.map(func(x) = if (x.id == id) ({x with challenge = ?challenge}) else x);
    c.profile.contact
  };
  // Fixed-term, single-slot package preview. No subscription or entitlement fields.
  type Offer = { title : Text; benefits : Text; region : Text; sport : Text; days : Nat; gross : Nat };
  type Listing = { id : Nat; club : Text; name : Text; offer : Offer; fee : Nat; revision : Nat; state : Text };
  // Public creative is a reviewed trading name only. Never expose company records,
  // buyer identities, URLs, checkout references, or member data to ad surfaces.
  type Brand = { id : Text; name : Text; industry : Text };
  type Placement = { id : Nat; revision : Nat; club : Text; name : Text; tier : Text; ends : Int };
  var approvedBrands : [Brand] = [];
  var reservedBrands : [(Nat, Nat, Brand)] = [];
  var placements : [Placement] = [];
  func brand(c : Company) : Brand { {id=c.id;name=c.profile.name;industry=c.profile.industry} };
  // One isolated Dev fixture. Never change the contact verification flag or grants.
  transient let rehearsalKey = Runtime.envVar<system>("IGNITE_DEV_REHEARSAL_WORKER");
  func rehearsal() : Bool {
    if (not devOnly or pinned or production or everConfigured or enabled or acquisition or
        sandboxWorker != null or preview.size() != 0 or companies.size() != 1 or listings.size() != 1 or
        orders.size() > 1 or testSubject == null or testSubject == rehearsalKey) return false;
    let ?key = rehearsalKey else return false;
    let ?subject = testSubject else return false;
    if (key.size() != 63 or not testing(Principal.fromText(subject))) return false;
    let c = companies[0];
    let l = listings[0];
    c.id == "1" and c.revision == 1 and not c.verified and c.profile.name == "Ignite Dev Test Sponsor" and
      l.id == 1 and l.club == "c843a3de-4f72-49b6-9b15-8c7f43e1d902" and l.name == "OpenCloud DEV Soccer Test" and
      l.offer.title == "Gold" and l.offer.benefits == "Dev simulation only - adult sponsor placement" and
      l.offer.gross == 10005 and l.fee == 1001 and l.offer.days == 30
  };
  func simulated(c : Company) : Bool { rehearsal() and c == companies[0] };
  func approved(c : Company) : Bool { simulated(c) or (c.verified and approvedBrands.any(func(b) = b == brand(c))) };
  public shared ({caller}) func brand_review_queue() : async [Brand] {
    if (not caller.isController()) throw Error.reject("Controller required");
    companies.filter(func(c) = c.verified).map<Company,Brand>(brand)
  };
  public shared ({caller}) func brand_ready(id : Text) : async Bool {
    if (not pilot(caller)) return false;
    let user = await* admitted(caller);
    pilot(caller) and companies.any(func(c) = c.id == id and c.owner == user and approved(c))
  };
  public shared ({caller}) func review_brand(expected : Brand, approve : Bool) : async () {
    if (not caller.isController()) throw Error.reject("Controller required");
    if (approve and not companies.any(func(c) = c.verified and brand(c) == expected))
      throw Error.reject("Refresh required");
    approvedBrands := approvedBrands.filter(func(b) = b.id != expected.id);
    if (approve) approvedBrands := approvedBrands.concat([expected])
  };
  func blocksTier(id : Nat, state : Text) : Bool {
    if (state == "Withdrawn") return false;
    if (state != "Paid" and state != "Test paid") return true;
    switch (payment(id)) {case (?s) if (s.state == "Refunded") return false; case null {}};
    placements.any(func(ad) = ad.id == id and ad.ends > Time.now())
  };
  func tierName(title : Text) : Bool {
    title == "Platinum" or title == "Gold" or title == "Silver" or title == "Bronze"
  };
  // Preserve existing four app tiers and order snapshots. Only explicitly
  // namespaced club-delivered offers are valid outside those tiers.
  func validTitle(title : Text) : Bool {
    tierName(title) or (title.startsWith(#text "Club · ") and normal(title).size() > 6 and title.size() <= 100)
  };
  func pro(id : Text) : async* Bool {
    var found = false;
    for (p in domains.values()) {
      let d : Domain = actor(p.toText());
      let #Ok(profile) = await d.get_club_profile(id) else return false;
      switch profile {
        case null {};
        case (?club) {
          if (found or club.id != id or not club.is_active or club.deleted_at_ms != null) return false;
          let #Ok(row) = await d.get_club_subscription(id) else return false;
          let ?s = row else return false;
          let team = s.plan == "team" or s.plan == "usd_v2_team" or s.plan.startsWith(#text "team_") or s.plan.startsWith(#text "usd_v2_team_");
          if (s.club_id != id or not (s.admin_pro_override or s.admin_pro_football_override or
              (not team and (s.is_pro or s.is_pro_football)))) return false;
          found := true
        }
      }
    };
    found
  };
  public shared ({caller}) func package_pro(club : Text) : async Bool {
    if (not pilot(caller)) throw Error.reject("Access required");
    ignore await* admitted(caller);
    ignore await* adminClub(club,caller);
    await* pro(club)
  };
  func checkOffer(club : Text, offer : Offer) : async* () {
    if (not validTitle(offer.title)) throw Error.reject("Invalid package");
    if (tierName(offer.title) and not (await* pro(club))) throw Error.reject("Club Pro required")
  };
  // Legacy queries cannot consult the subscription authority. Fail closed.
  public query func club_placements(_club : Text) : async [Placement] { [] };
  public shared ({caller}) func active_placements(club : Text) : async [Placement] {
    if (not pilot(caller) or club == "" or not placements.any(func(a) = a.club == club and a.ends > Time.now())) return [];
    if (not (await* pro(club))) return [];
    if (not pilot(caller) or club == "") return [];
    let now = Time.now();
    placements.filter(func(ad) {
      if (ad.club != club or now >= ad.ends) return false;
      let ?s = payment(ad.id) else return false;
      if (s.revision != ad.revision or s.state != "Paid" or s.refunded != 0 or s.feeReturned != 0) return false;
      let ?o = orders.find(func(x) = x.listing.id == ad.id) else return false;
      o.listing.revision == ad.revision and o.listing.club == club and o.reference == ?s.session and
      companies.any(func(c) = c.id == o.business and c.profile.name == ad.name and approved(c))
    })
  };

  type Order = { listing : Listing; business : Text; created : Int; reference : ?Text };
  type PackageAction = { #create : Offer; #edit : Offer; #withdraw };
  var listings : [Listing] = [];
  var orders : [Order] = [];
  var sandboxWorker : ?Principal = null;

  // Stable side ledger keyed by listing and revision. Existing orders remain quarantined
  // until reviewed, since they predate account binding.
  type Settlement = {
    id : Nat; revision : Nat; version : Nat; account : Text; session : Text; url : Text;
    state : Text; refunded : Nat; feeReturned : Nat; updated : Int
  };
  type Journal = {id : Nat; revision : Nat; state : Text; updated : Int; gross : Nat; fee : Nat; refunded : Nat; feeReturned : Nat};
  var settlements : [Settlement] = [];
  var journal : [Journal] = [];
  var sellers : [(Nat, Principal)] = [];
  var buyers : [(Nat, Principal)] = [];

  public shared ({caller}) func commission_marketplace(service : Principal) : async () {
    if (devOnly) throw Error.reject("Preview only");
    if (not caller.isController() or production or everConfigured or enabled or preview.size() != 0 or
        companies.size() != 0 or rows.size() != 0 or listings.size() != 0 or journal.size() != 0 or sandboxWorker != null or
        service.isAnonymous() or service.isController() or service == mailWorker() or service == identity)
      throw Error.reject("Dedicated empty production ledger and worker required");
    production := true;
    productionWorker := ?service;
    epoch += 1
  };
  public shared ({caller}) func rotate_marketplace_worker(service : ?Principal) : async () {
    if (not caller.isController() or not production or businessOpen()) throw Error.reject("Pause first");
    switch service {
      case (?p) if (p.isAnonymous() or p.isController() or p == mailWorker() or p == identity) throw Error.reject("Dedicated worker required");
      case null {}
    };
    readyUntil := 0;
    productionWorker := service;
    epoch += 1
  };
  public shared func marketplace_status() : async {production:Bool;open:Bool} {
    {production;open=production and enabled and productionWorker != null and domains.size() > 0}
  };
  func worker(p : Principal) : Bool {
    if (rehearsal() and rehearsalKey == ?p.toText() and not p.isController()) return true;
    not p.isAnonymous() and (if (production) productionWorker == ?p else sandboxWorker == ?p and preview.size() > 0)
  };
  func sessionPrefix() : Text {if (production) "cs_live_" else "cs_test_"};
  // Expiring service attestations never survive an upgrade or worker rotation.
  transient var readyAccounts : [(Text, Text)] = [];
  transient var readyUntil : Int = 0;
  public shared ({caller}) func attest_destinations(accounts : [(Text,Text)]) : async () {
    if (acquisition or not production or not worker(caller) or accounts.size() > 250) throw Error.reject("Worker required");
    for ((club,account) in accounts.values()) {
      if (club == "" or club.size() > 128 or not account.startsWith(#text "acct_") or account.size() > 100 or
          accounts.filter(func(pair) = pair.0 == club or pair.1 == account).size() != 1)
        throw Error.reject("Invalid destination")
    };
    readyAccounts := accounts;
    readyUntil := Time.now() + 300_000_000_000
  };
  func ready(club : Text) : Bool {
    not production or (Time.now() < readyUntil and readyAccounts.any(func(pair) = pair.0 == club))
  };
  // Keep Stripe's single-use links out of persistent club and package records.
  type SetupJob = {club:Text; admin:Principal; serial:Nat; generation:Nat; created:Int; expiresAt:Int; state:Text; url:Text};
  transient var setups : [SetupJob] = [];
  var setupSerial : Nat = 0;
  func currentSetup(j:SetupJob) : Bool {
    j.generation == epoch and Time.now() < j.expiresAt
  };
  public shared ({caller}) func club_payout(club:Text, request:Bool) : async {state:Text;url:Text} {
    let start = epoch;
    if (not pilot(caller) or club == "" or club.size() > 128) throw Error.reject("Club required");
    ignore await* adminClub(club,caller);
    ignore await* admitted(caller);
    if (start != epoch or not pilot(caller)) throw Error.reject("Refresh");
    if (not production) return {state="Preview";url=""};
    setups := setups.filter(currentSetup);
    if (ready(club)) {
      setups := setups.filter(func(j) = j.club != club);
      return {state="Ready";url=""}
    };
    let mine = func(j:SetupJob) : Bool { j.club == club and j.admin == caller };
    switch(setups.find(mine)) {
      case (?j) {
        if (j.url != "") {
          if (not request) return {state="Continue";url=""};
          setups := setups.filter(func(x) = not mine(x));
          return {state="Continue";url=j.url}
        };
        if (not request or Time.now() < j.created + 300_000_000_000) return {state=j.state;url=""}
      };
      case null { if (not request) return {state="Required";url=""} }
    };
    setups := setups.filter(func(j) = not mine(j));
    if (setups.size() >= 250) throw Error.reject("Queue full");
    setupSerial += 1;
    setups := setups.concat([{club;admin=caller;serial=setupSerial;generation=start;created=Time.now();expiresAt=Time.now()+604_800_000_000_000;state="Pending";url=""}]);
    {state="Pending";url=""}
  };
  public shared ({caller}) func payout_requests() : async [(Nat,Text,Principal)] {
    if (not production or not enabled or (not worker(caller) and not caller.isController())) throw Error.reject("Worker required");
    setups.filter(func(j) = currentSetup(j) and j.url == "" and not ready(j.club)).map(func(j) = (j.serial,j.club,j.admin))
  };
  public shared ({caller}) func payout_reply(serial:Nat,url:Text,expiresAtSeconds:Nat) : async () {
    if (not production or not enabled or not worker(caller)) throw Error.reject("Worker required");
    if (url != "" and (url.size() > 2048 or not url.startsWith(#text "https://connect.stripe.com/setup/"))) throw Error.reject("Invalid link");
    let ?job = setups.find(func(j) = currentSetup(j) and j.serial == serial and j.url == "") else throw Error.reject("Expired");
    // Stripe supplies Unix seconds. Never retain a link past either deadline.
    let providerExpiry : Int = expiresAtSeconds * 1_000_000_000;
    let now = Time.now();
    if (url != "" and providerExpiry <= now + 60_000_000_000) throw Error.reject("Expired link");
    let cap = now + 600_000_000_000;
    let expiresAt = if (url == "") job.expiresAt else if (providerExpiry < cap) providerExpiry else cap;
    setups := setups.map(func(j) = if (j.serial != serial) j else ({job with url;state="Review";expiresAt}))
  };

  func payment(id : Nat) : ?Settlement { settlements.find(func(s) = s.id == id) };
  func record(o : Order, s : Settlement) {
    let next = {s with version=s.version+1;updated=Time.now()};
    settlements := settlements.filter(func(x) = x.id != s.id).concat([next]);
    journal := journal.concat([{id=s.id;revision=s.revision;state=s.state;updated=next.updated;
      gross=o.listing.offer.gross;fee=o.listing.fee;refunded=s.refunded;feeReturned=s.feeReturned}])
  };
  func release(o : Order, s : Settlement) {
    record(o,{s with state="Expired";url=""});
    orders := orders.filter(func(x) = x.listing.id != s.id);
    buyers := buyers.filter(func(x) = x.0 != s.id);
    writeListing({o.listing with state="Review";revision=s.revision+2})
  };
  public shared ({caller}) func settlement_log(offset : Nat) : async [Journal] {
    if (not caller.isController()) throw Error.reject("Controller required");
    if (offset >= journal.size()) return [];
    journal.sliceToArray(offset, Nat.min(offset+50,journal.size()))
  };
  public shared ({caller}) func checkout_status(id : Nat) : async {state:Text;url:Text;refunded:Nat} {
    if (not pilot(caller)) throw Error.reject("Preview only");
    let user = await* admitted(caller);
    let ?o = orders.find(func(x) = x.listing.id == id) else throw Error.reject("Unavailable");
    let ?s = payment(id) else throw Error.reject("Review required");
    if (not companies.any(func(c) = c.id == o.business and c.owner == user and (c.verified or (testing(caller) and simulated(c))))) throw Error.reject("Owner required");
    {state=s.state;url=if (s.state == "Open") s.url else "";refunded=s.refunded}
  };
  public shared ({caller}) func sandbox_status(id : Nat) : async Settlement {
    if (not worker(caller)) throw Error.reject("Worker required");
    let ?s = payment(id) else throw Error.reject("Unavailable");
    s
  };
  public shared ({caller}) func sandbox_queue() : async [Nat] {
    if (not worker(caller)) throw Error.reject("Worker required");
    orders.map(func(o) = o.listing.id)
  };
  public shared ({caller}) func begin_checkout(id : Nat, revision : Nat, account : Text) : async Settlement {
    if (acquisition or not worker(caller) or not account.startsWith(#text "acct_") or account.size() > 100) throw Error.reject("Worker required");
    let start = epoch;
    let ?(_,seller) = sellers.find(func(x) = x.0 == id) else throw Error.reject("Review required");
    let ?(_,buyer) = buyers.find(func(x) = x.0 == id) else throw Error.reject("Review required");
    let ?o = orders.find(func(x) = x.listing.id == id and x.listing.revision == revision) else throw Error.reject("Unavailable");
    await* checkOffer(o.listing.club,o.listing.offer);
    let club = await* adminClub(o.listing.club,seller);
    ignore await* admitted(seller);
    let user = await* admitted(buyer);
    let ?s = payment(id) else throw Error.reject("Unavailable");
    if (not policy.payments or epoch != start or not worker(caller) or s.revision != revision or club.name != o.listing.name or
        not pilot(seller) or not pilot(buyer) or not companies.any(func(c) = c.owner == user and c.id == o.business and approved(c) and reservedBrands.any(func(b) = b == (id,revision,brand(c)))))
      throw Error.reject("Refresh required");
    if (production and (not ready(o.listing.club) or not readyAccounts.any(func(pair) = pair.0 == o.listing.club and pair.1 == account))) throw Error.reject("Destination unavailable");
    if (s.state == "Creating" and s.account == account) return s;
    if (s.state != "Reserved" or Time.now() >= o.created + 900_000_000_000) throw Error.reject("Reservation unavailable");
    record(o,{s with account;state="Creating"});
    let ?next = payment(id) else throw Error.reject("Unavailable");
    next
  };
  public shared ({caller}) func bind_checkout(id : Nat, revision : Nat, session : Text, url : Text) : async () {
    if (not worker(caller) or not session.startsWith(#text (sessionPrefix())) or session.size() > 128 or
      not url.startsWith(#text ("https://checkout.stripe.com/c/pay/" # session)) or url.size() > 4096) throw Error.reject("Invalid checkout");
    let ?o = orders.find(func(x) = x.listing.id == id) else throw Error.reject("Unavailable");
    let ?s = payment(id) else throw Error.reject("Unavailable");
    if (s.revision != revision or s.state != "Creating" or settlements.any(func(x) = x.session == session))
      throw Error.reject("Conflict");
    record(o,{s with state="Open";session;url})
  };
  public shared ({caller}) func expire_checkout(id : Nat, revision : Nat, session : Text) : async () {
    if (not worker(caller)) throw Error.reject("Worker required");
    let ?o = orders.find(func(x) = x.listing.id == id) else throw Error.reject("Unavailable");
    let ?s = payment(id) else throw Error.reject("Unavailable");
    // An issued link can only be released after provider-confirmed expiry.
    if (s.revision != revision or s.session != session or o.reference != null or
      (s.state != "Open" and not (s.state == "Reserved" and Time.now() >= o.created + 900_000_000_000)))
      throw Error.reject("Cannot release");
    release(o,s)
  };
  public shared ({caller}) func approve_test_refund(id : Nat, revision : Nat, session : Text) : async () {
    if (production) throw Error.reject("Test only");
    await* tryRefund(caller,id,revision,session)
  };
  public shared ({caller}) func approve_package_refund(id : Nat, revision : Nat, session : Text) : async () {
    if (not production) throw Error.reject("Production only");
    await* tryRefund(caller,id,revision,session)
  };
  func tryRefund(caller : Principal,id : Nat,revision : Nat,session : Text) : async* () {
    if (not caller.isController()) throw Error.reject("Controller required");
    let ?o = orders.find(func(x) = x.listing.id == id) else throw Error.reject("Unavailable");
    let ?s = payment(id) else throw Error.reject("Unavailable");
    if (s.state != "Paid" or s.session != session or s.revision != revision) throw Error.reject("Not refundable");
    record(o,{s with state="Refund approved"})
  };
  public shared ({caller}) func reconcile_adjustment(id : Nat, version : Nat, session : Text,
    refunded : Nat, feeReturned : Nat, disputed : Bool) : async () {
    if (not worker(caller)) throw Error.reject("Worker required");
    let ?o = orders.find(func(x) = x.listing.id == id) else throw Error.reject("Unavailable");
    let ?s = payment(id) else throw Error.reject("Unavailable");
    if (s.version != version or o.reference != ?session or s.session != session or
        refunded < s.refunded or refunded > o.listing.offer.gross or feeReturned < s.feeReturned or feeReturned > o.listing.fee)
      throw Error.reject("Stale or invalid adjustment");
    let state = if (disputed) "Disputed" else if (refunded == o.listing.offer.gross and feeReturned == o.listing.fee) "Refunded"
      else if (refunded > 0 or feeReturned > 0) "Review refund" else if (s.state == "Refund approved") s.state else "Paid";
    if (state == s.state and refunded == s.refunded and feeReturned == s.feeReturned) return;
    record(o,{s with state;refunded;feeReturned})
  };

  func pilot(p : Principal) : Bool {
    not p.isAnonymous() and (if (production) enabled and productionWorker != null and domains.size() > 0 else testing(p) or preview.any(func(x) = x == p))
  };
  func getListing(id : Nat, revision : Nat) : ?Listing {
    listings.find(func(l) = l.id == id and l.revision == revision)
  };
  func writeListing(l : Listing) {
    listings := listings.map(func(x) = if (x.id == l.id) l else x)
  };
  type FeePolicy = {bps:Nat; minimum:Nat; maximum:?Nat; payments:Bool; version:Nat};
  type FeeChange = {policy:FeePolicy; by:Principal; at:Int};
  var policy : FeePolicy = {bps=1000; minimum=0; maximum=null; payments=true; version=0};
  var feeLog : [FeeChange] = [];
  var feeAdmins : [Principal] = [];
  // Listing IDs are never reused. Editing replaces the price before reservation only.
  var destinationIds : [Nat] = [];
  public shared ({caller}) func set_fee_admins(ids:[Principal]) : async () {
    if (not caller.isController() or ids.size() > 10 or ids.any(func(p)=p.isAnonymous()))
      throw Error.reject("Controller required");
    feeAdmins := ids
  };
  func feeAdmin(p:Principal) : Bool { feeAdmins.any(func(x)=x==p) };
  public shared func sponsorship_fees() : async FeePolicy { policy };
  public shared ({caller}) func fee_history() : async [FeeChange] {
    if (not feeAdmin(caller)) throw Error.reject("Fee administrator required");
    feeLog
  };
  public shared ({caller}) func update_fees(input:FeePolicy) : async FeePolicy {
    if (not feeAdmin(caller)) throw Error.reject("Fee administrator required");
    if (input.version != policy.version) throw Error.reject("Refresh pricing");
    if (input.bps > 10000 or input.minimum > 99999899 or (input.bps == 0 and input.minimum != 0))
      throw Error.reject("Invalid rate or minimum");
    switch (input.maximum) {
      case (?cap) { if (cap < input.minimum or cap > 99999899) throw Error.reject("Invalid maximum") };
      case null {}
    };
    policy := {input with version=policy.version+1};
    feeLog := [{policy;by=caller;at=Time.now()}].concat(feeLog);
    policy
  };
  func quote(offer : Offer) : ?Nat {
    if (not validTitle(offer.title) or offer.title.size() > 100 or normal(offer.benefits) == "" or
        offer.benefits.size() > 1200 or offer.region.size() > 80 or offer.sport.size() > 80 or
        offer.days < 1 or offer.days > 730 or offer.gross < 100 or offer.gross > 99_999_999) return null;
    // Input is the club amount. Store the all-in total for every downstream reader.
    let amount = Nat.max(policy.minimum,(offer.gross * policy.bps + 5000) / 10000);
    let fee = switch (policy.maximum) { case null amount; case (?cap) Nat.min(cap,amount) };
    if (offer.gross + fee > 99_999_999) null else ?fee
  };

  // Stale forms supplied an all-inclusive price. Never reinterpret it as club proceeds.
  public shared func club_package(_club : Text, _id : Nat, _revision : Nat, _action : PackageAction) : async Listing {
    throw Error.reject("Refresh Ignite before changing sponsorship pricing")
  };

  public shared ({caller}) func club_package_net(club : Text, id : Nat, revision : Nat, action : PackageAction, expected : ?Nat) : async Listing {
    if (not pilot(caller)) throw Error.reject("Preview only");
    let start = epoch;
    switch action {
      case (#create(o)) { if (id != 0 or revision != 0) throw Error.reject("Invalid creation"); await* checkOffer(club,o) };
      case (#edit(o)) { await* checkOffer(club,o) };
      case (#withdraw) {}
    };
    let profile = await* adminClub(club,caller);
    ignore await* admitted(caller);
    if (start != epoch or not pilot(caller)) throw Error.reject("Refresh");
    switch action {
      case (#withdraw) {};
      case _ { if (expected != ?policy.version and not (expected == null and policy.version == 0)) throw Error.reject("Refresh pricing") }
    };
    let next = switch action {
      case (#create(offer)) {
        let ?fee = quote(offer) else throw Error.reject("Invalid package");
        if (listings.size() >= 100 or listings.any(func(l) = l.club == club and blocksTier(l.id,l.state) and
          normal(l.offer.title) == normal(offer.title))) throw Error.reject("Duplicate or full");
        {id=listings.size()+1; revision=1; club; name=profile.name; offer={offer with gross=offer.gross+fee}; fee; state="Review"}
      };
      case _ {
        let ?l = getListing(id,revision) else throw Error.reject("Refresh");
        if (l.club != club or (l.state != "Review" and l.state != "Available")) throw Error.reject("Unavailable");
        switch action {
          case (#edit(offer)) {
            if (listings.any(func(x) = x.id != id and x.club == club and blocksTier(x.id,x.state) and normal(x.offer.title) == normal(offer.title))) throw Error.reject("Duplicate tier");
            let ?fee = quote(offer) else throw Error.reject("Invalid package");
            {l with offer={offer with gross=offer.gross+fee}; fee; name=profile.name; revision=revision+1; state="Review"}
          };
          case _ ({l with revision=revision+1;state="Withdrawn"})
        }
      }
    };
    if (id == 0 and revision == 0 and next.revision == 1) listings := listings.concat([next])
    else if (next.revision > 1) writeListing(next)
    else throw Error.reject("Invalid creation");
    if (next.state == "Review" and not destinationIds.any(func(x)=x==next.id)) destinationIds := destinationIds.concat([next.id]);
    sellers := sellers.filter(func(x) = x.0 != next.id).concat([(next.id,caller)]);
    next
  };

  public query func published_packages() : async [{id:Nat;name:Text;offer:Offer;revision:Nat}] {
    if (not production or not enabled or productionWorker == null or domains.size() == 0) return [];
    listings.filterMap<Listing,{id:Nat;name:Text;offer:Offer;revision:Nat}>(func(l){
      if(l.state != "Available" or not ready(l.club)) return null;
      ?{id=l.id;name=l.name;offer=l.offer;revision=l.revision}
    })
  };
  public shared ({caller}) func package_catalog(club : Text) : async [Listing] {
    if (not pilot(caller)) throw Error.reject("Preview only");
    let start = epoch;
    if (club != "") ignore await* adminClub(club,caller);
    ignore await* admitted(caller);
    if (start != epoch or not pilot(caller)) throw Error.reject("Refresh");
    listings.filter(func(l) = if (club == "") l.state == "Available" and ready(l.club) else l.club == club)
  };

  public shared ({caller}) func review_queue() : async [Listing] {
    if (not caller.isController()) throw Error.reject("Controller required");
    listings.filter(func(l) = l.state == "Review")
  };
  public shared ({caller}) func review_package(id : Nat, revision : Nat, approve : Bool) : async () {
    if (not caller.isController() and not (id == 1 and testing(caller) and rehearsal())) throw Error.reject("Controller required");
    let ?l = getListing(id,revision) else throw Error.reject("Refresh");
    if (approve) {
      let start = epoch;
      await* checkOffer(l.club,l.offer);
      if (epoch != start or getListing(id,revision) == null) throw Error.reject("Refresh")
    };
    if (approve and not ready(l.club)) throw Error.reject("Destination unavailable");
    if (l.state != "Review" and (approve or l.state != "Available")) throw Error.reject("Unavailable");
    writeListing({l with revision=revision+1; state=if (approve) "Available" else "Withdrawn"})
  };

  // A connected business can receive a private offer, never an automatic debit.
  // Only pending requests live here. Accepted ones become ordinary ledger orders.
  type RequestTarget = { key : Nat; name : Text };
  type RequestView = { listing : Listing; sponsor : Text; due : Int; overdue : Bool };
  type Request = { id : Nat; revision : Nat; sponsor : Brand; key : Nat; due : Int };
  var requests : [Request] = [];
  // One preference per verified contact. Re-verification never transfers consent.
  type Consent = { business : Text; revision : Nat };
  var reminderConsents : [Consent] = [];
  public shared ({caller}) func request_reminders(id : Text, change : ?Bool) : async Bool {
    let user = await* admitted(caller);
    let ?c = companies.find(func(x) = x.id == id and x.owner == user and x.verified)
      else throw Error.reject("Verified owner required");
    let key = {business=id;revision=c.revision};
    switch change {
      case null {};
      case (?on) {
        reminderConsents := reminderConsents.filter(func(x) = x.business != id);
        if (on) reminderConsents := reminderConsents.concat([key])
      }
    };
    reminderConsents.any(func(x) = x == key)
  };

  type Attempt = {id:Nat;revision:Nat;late:Bool;count:Nat;next:Int;accepted:Bool};
  var reminderAttempts : [Attempt] = [];
  transient var sending : ?{ticket:Text;job:Attempt;until:Int;generation:Nat} = null;
  transient let remindersOn = devRelay and Runtime.envVar<system>("IGNITE_DEV_REQUEST_REMINDERS") == ?"1";
  func reminderContact(job:Attempt, now:Int) : ?Text {
    let ?r = requests.find(func(x) = x.id == job.id and x.revision == job.revision) else return null;
    let day = 86_400_000_000_000;
    let start = if (job.late) r.due + day else r.due - day;
    if (now < start or now >= start + day) return null;
    let ?l = getListing(r.id,r.revision) else return null;
    if (l.state != "Requested" or recipient(r.key,l.club) != ?r.sponsor) return null;
    let ?c = companies.find(func(x) = x.id == r.sponsor.id) else return null;
    if (not reminderConsents.any(func(x) = x.business == c.id and x.revision == c.revision)) return null;
    ?c.profile.contact
  };
  func nextReminder(now:Int) : ?Attempt {
    for (r in requests.values()) {
      let late = now >= r.due;
      let prior = reminderAttempts.find(func(x) = x.id == r.id and x.revision == r.revision and x.late == late);
      let job : Attempt = switch prior {
        case (?x) x;
        case null ({id=r.id;revision=r.revision;late;count=0;next=0;accepted=false})
      };
      if (not job.accepted and job.count < 3 and now >= job.next and reminderContact(job,now) != null) return ?job
    };
    null
  };
  public query func reminder_delivery(ticket:Text) : async ?{address:Text;key:Text;late:Bool} {
    let ?s = sending else return null;
    if (not remindersOn or not relayReady() or s.generation != epoch or ticket != s.ticket or Time.now() >= s.until) return null;
    let ?address = reminderContact(s.job,Time.now()) else return null;
    ?{address;key=Nat.toText(s.job.id) # "-" # Nat.toText(s.job.revision);late=s.job.late}
  };
  func runReminder() : async () {
    if (not remindersOn or not relayReady() or nextReminder(Time.now()) == null) return;
    let ic : actor {raw_rand : shared () -> async Blob} = actor "aaaaa-aa";
    let bytes = await ic.raw_rand();
    let now = Time.now();
    if (not relayReady() or bytes.size() != 32) return;
    switch sending { case (?s) if (s.until > now) return; case null {} };
    let ?job = nextReminder(now) else return;
    let ticket = hex(Blob.toArray(bytes));
    let attempt = {job with count=job.count+1;next=now+900_000_000_000};
    reminderAttempts := reminderAttempts.filter(func(x) =
      x.id != job.id and requests.any(func(r) = r.id == x.id and r.revision == x.revision)).concat([attempt]);
    sending := ?{ticket;job;until=now+90_000_000_000;generation=epoch};
    let ok = await* sendTicket(ticket);
    let ?s = sending else return;
    if (s.ticket != ticket) return;
    sending := null;
    if (ok) reminderAttempts := reminderAttempts.map(func(x) = if (x == attempt) ({x with accepted=true}) else x)
  };

  func linked(row : Row, club : Text) : Bool {
    not row.archived and (switch (row.receipt) { case (?receipt) receipt.club == club; case null false })
  };
  func recipient(key : Nat, club : Text) : ?Brand {
    let ?r = rows.find(func(x) = x.key == key and linked(x,club)) else return null;
    let ?c = companies.find(func(x) = x.id == r.business and x.verified and approved(x)) else return null;
    ?brand(c)
  };
  func requestAccess(caller : Principal, club : Text, business : Text) : async* () {
    if (not pilot(caller) or ((club == "") == (business == ""))) throw Error.reject("Unavailable");
    let start = epoch;
    let user = await* admitted(caller);
    if (club != "") ignore await* adminClub(club,caller)
    else if (not companies.any(func(c) = c.id == business and c.owner == user and c.verified))
      throw Error.reject("Owner required");
    if (start != epoch or not pilot(caller)) throw Error.reject("Refresh")
  };
  public shared ({caller}) func request_targets(club : Text) : async [RequestTarget] {
    await* requestAccess(caller,club,"");
    rows.filterMap<Row,RequestTarget>(func(r){
      if (not linked(r,club)) return null;
      let ?c = companies.find(func(x) = x.id == r.business and x.verified and approved(x)) else return null;
      ?{key=r.key;name=c.profile.name}
    })
  };
  public shared ({caller}) func request_payment(id : Nat, revision : Nat, key : Nat, days : Nat) : async () {
    let ?item = getListing(id,revision) else throw Error.reject("Refresh");
    if (not pilot(caller) or days < 1 or days > 90) throw Error.reject("Unavailable");
    let start = epoch;
    await* checkOffer(item.club,item.offer);
    await* requestAccess(caller,item.club,"");
    let ?l = getListing(id,revision) else throw Error.reject("Refresh");
    if (start != epoch or l.state != "Available" or not ready(l.club)) throw Error.reject("Unavailable");
    let ?sponsor = recipient(key,l.club) else throw Error.reject("Connection required");
    let due = Time.now() + days * 86_400_000_000_000;
    requests := requests.concat([{id;revision=revision+1;key;sponsor;due}]);
    writeListing({l with state="Requested";revision=revision+1})
  };
  public shared ({caller}) func payment_requests(club : Text, business : Text) : async [RequestView] {
    await* requestAccess(caller,club,business);
    let now = Time.now();
    requests.filterMap<Request,RequestView>(func(r){
      let ?listing = getListing(r.id,r.revision) else return null;
      if (if (club != "") listing.club != club else r.sponsor.id != business) return null;
      ?{listing;sponsor=r.sponsor.name;due=r.due;overdue=now > r.due}
    })
  };
  type PaymentLine = { id : Nat; name : Text; title : Text; gross : Nat; fee : Nat;
    state : Text; refunded : Nat; feeReturned : Nat };
  public shared ({caller}) func payment_lines(club : Text, business : Text) : async [PaymentLine] {
    await* requestAccess(caller,club,business);
    orders.filterMap<Order,PaymentLine>(func(o){
      let l = o.listing;
      if (if (club != "") l.club != club else o.business != business) return null;
      let ?s = payment(l.id) else return null;
      if (s.revision != l.revision) return null;
      ?{id=l.id;name=l.name;title=l.offer.title;gross=l.offer.gross;fee=l.fee;
        state=s.state;refunded=s.refunded;feeReturned=s.feeReturned}
    })
  };

  public shared ({caller}) func close_request(id : Nat, revision : Nat, business : Text) : async () {
    let ?item = getListing(id,revision) else throw Error.reject("Refresh");
    await* requestAccess(caller,if (business == "") item.club else "",business);
    let ?l = getListing(id,revision) else throw Error.reject("Refresh");
    if (l.state != "Requested" or not requests.any(func(r) = r.id == id and r.revision == revision and
        (business == "" or r.sponsor.id == business))) throw Error.reject("Unavailable");
    requests := requests.filter(func(r) = r.id != id);
    writeListing({l with state="Review";revision=revision+1})
  };

  public shared ({caller}) func reserve_package(id : Nat, revision : Nat, business : Text) : async Order {
    if (not pilot(caller)) throw Error.reject("Preview only");
    let generation = epoch;
    let ?snapshot = getListing(id,revision) else throw Error.reject("Refresh");
    await* checkOffer(snapshot.club,snapshot.offer);
    let user = await* admitted(caller);
    let ?c = companies.find(func(x) = x.id == business and (x.verified or (testing(caller) and simulated(x))) and x.owner == user)
      else throw Error.reject("Verified owner required");
    let ?l = getListing(id,revision) else throw Error.reject("Refresh");
    let privateOffer = l.state == "Requested" and requests.any(func(r) =
      r.id == id and r.revision == revision and r.sponsor == brand(c) and recipient(r.key,l.club) == ?r.sponsor);
    if (not policy.payments or generation != epoch or (l.state != "Available" and not privateOffer) or not ready(l.club) or not pilot(caller)) throw Error.reject("Unavailable");
    if (not approved(c) or not validTitle(l.offer.title)) throw Error.reject("Sponsor or tier review required");
    if (privateOffer) requests := requests.filter(func(r) = r.id != id);
    let order : Order = {listing=l;business=c.id;created=Time.now();reference=null};
    reservedBrands := reservedBrands.filter(func(x) = x.0 != id).concat([(id,revision,brand(c))]);
    orders := orders.concat([order]);
    buyers := buyers.filter(func(x) = x.0 != id).concat([(id,caller)]);
    record(order,{id;revision;version=0;account="";session="";url="";state="Reserved";refunded=0;feeReturned=0;updated=Time.now()});
    writeListing({l with state="Reserved";revision=revision+1});
    order
  };

  public shared ({caller}) func package_orders(business : Text) : async [Order] {
    if (not pilot(caller)) throw Error.reject("Preview only");
    let user = await* admitted(caller);
    if (not companies.any(func(c) = c.id == business and c.owner == user)) throw Error.reject("Owner required");
    orders.filter(func(o) = o.business == business)
  };

  public shared ({caller}) func set_sandbox_worker(worker : ?Principal) : async () {
    if (not caller.isController()) throw Error.reject("Controller required");
    if (production) throw Error.reject("Test only");
    switch worker {
      case (?p) if (p.isAnonymous() or p.isController() or p == identity or p == mailWorker() or preview.any(func(t) = t == p))
        throw Error.reject("Dedicated sandbox worker required");
      case null {}
    };
    sandboxWorker := worker
  };
  public shared ({caller}) func sandbox_order(id : Nat) : async (Order and {destination:?Bool}) {
    if (not worker(caller)) throw Error.reject("Worker required");
    let ?o = orders.find(func(x) = x.listing.id == id) else throw Error.reject("Unavailable");
    {o with destination=if (destinationIds.any(func(x)=x==id)) ?true else null}
  };
  public shared ({caller}) func sandbox_receipt(id : Nat, ref : Text, gross : Nat, fee : Nat) : async () {
    if (not worker(caller)) throw Error.reject("Worker required");
    let ?o = orders.find(func(x) = x.listing.id == id) else throw Error.reject("Unavailable");
    if (o.listing.offer.gross != gross or o.listing.fee != fee or ref.size() > 128 or not ref.startsWith(#text (sessionPrefix())))
      throw Error.reject("Mismatch");
    let ?s = payment(id) else throw Error.reject("No checkout");
    if (s.session != ref) throw Error.reject("Session mismatch");
    if (o.reference == ?ref) return;
    if (s.state != "Open") throw Error.reject("Checkout unavailable");
    if (o.reference != null or orders.any(func(x) = x.reference == ?ref)) throw Error.reject("Duplicate");
    switch (reservedBrands.find(func(b) = b.0 == id and b.1 == s.revision and b.2.id == o.business)) {
      case (?(_,_,company)) {
    let ad : Placement = {id;revision=o.listing.revision;club=o.listing.club;name=company.name;
      tier=normal(o.listing.offer.title);ends=Time.now()+o.listing.offer.days*86_400_000_000_000};
    if (tierName(o.listing.offer.title)) placements := placements.concat([ad]);
      }; case null {}
    };
    record(o,{s with state="Paid";url=""});
    orders := orders.map(func(x) = if (x.listing.id == id) ({x with reference=?ref}) else x);
    writeListing({o.listing with state=if (production) "Paid" else "Test paid"; revision=o.listing.revision+2})
  };
  transient let reminderTimer = if (remindersOn) ?Timer.recurringTimer<system>(#seconds 300,runReminder) else null;
}
