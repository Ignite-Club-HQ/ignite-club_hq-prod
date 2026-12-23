// Active OpenCloud PROD groups from deploy/opencloud/prod.json. Each service
// can resolve only its own role and group, even when a different role's ID is passed.
module {
  let groups = [
    {
      club = "fndr2-iyaaa-aaac5-aaeda-cai";
      points = "fkcxo-faaaa-aaac5-aaedq-cai";
      events = "eanvu-hqaaa-aaac5-aaeeq-cai";
      queue = "eslcn-laaaa-aaac5-aaehq-cai";
      messaging = "e4jpf-qqaaa-aaac5-aaegq-cai";
      media = "e3ijr-5iaaa-aaac5-aaega-cai";
    },
    {
      club = "ggvhz-oaaaa-aaac5-aaejq-cai";
      points = "gtswu-piaaa-aaac5-aaeka-cai";
      events = "g5q34-uyaaa-aaac5-aaela-cai";
      queue = "hl3dx-biaaa-aaac5-aaeoa-cai";
      messaging = "hz5uo-nyaaa-aaac5-aaena-cai";
      media = "hq67s-3qaaa-aaac5-aaemq-cai";
    },
  ];

  public func pointsFor(canister : Text, service : { #Club; #Events; #Queue; #Messaging; #Media }) : ?Text {
    for (group in groups.values()) {
      let expected = switch (service) {
        case (#Club) group.club;
        case (#Events) group.events;
        case (#Queue) group.queue;
        case (#Messaging) group.messaging;
        case (#Media) group.media;
      };
      if (expected == canister) return ?group.points;
    };
    null
  };

  public func peerForPoints(canister : Text, service : { #Events; #Queue; #Messaging; #Media }) : ?Text {
    for (group in groups.values()) {
      if (group.points == canister) {
        return ?(switch (service) {
          case (#Events) group.events;
          case (#Queue) group.queue;
          case (#Messaging) group.messaging;
          case (#Media) group.media;
        });
      };
    };
    null
  };
}
