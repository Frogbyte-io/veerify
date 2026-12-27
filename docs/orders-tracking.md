# Orders: parcels and tracking

Marking items ordered creates an order (one per store). Each order can have several parcels, each with a tracking number
or a pasted carrier link, and optionally which of the items it brings.

## Without setup

Parcels link to the carrier's own page, and "Mark received" on a parcel (or Received on the item) is by hand. This always
works, also when a carrier is not covered, a number is wrong or the provider is down.

## Live tracking

Set `TRACK17_API_KEY` (a free account at https://api.17track.net, Settings, Security, Access Key). The job `orders:tracking`
runs every 5 minutes: it registers new parcels and reads the others about once an hour. When every parcel of an item is
delivered, the item becomes received. The people who asked for or ordered it are notified when a parcel is ready to pick
up, delivered or has a problem (Settings, Notifications, Parcels).

What leaves Veerify: the tracking number and the carrier. Not the items, names or addresses.

### Why 17TRACK

Compared in December 2026, from the providers' own documentation:

| Provider        | Free                                | Posten/Bring, PostNord | Notes                                               |
| --------------- | ----------------------------------- | ---------------------- | --------------------------------------------------- |
| 17TRACK         | 200 numbers once per account        | Yes, listed            | One quota per number; reading it afterwards is free |
| Ship24          | 10 per month                        | Not confirmed          | Too few                                             |
| AfterShip       | API only on paid plans              | Yes                    | Paid                                                |
| Bring, PostNord | Own API per carrier with an account | Only their own         | No cover for parcels from other stores              |

17TRACK covers the Nordic carriers and the ones stores abroad use. The 200 numbers are not renewed. When they are used up,
parcels keep their link and say that live tracking is not available; buying more needs a decision. The provider is one
file, `server/services/orders/track17.ts`.

## The orders email address

Orders settings, Tracking, New address: an address on one of the project's domains with the behaviour **Orders**. The
project's Inbox must be on, since that is where mail arrives. Use the address at the stores, or forward shipping emails to
it.

An email with tracking numbers is matched to one open order of the workspace, in any project:

1. an order whose number is in the email (several with the same number: the one from the sender's store), else
2. the only open order from the sender's store, when it has no order number yet, else
3. the order that already has that tracking number.

A matched email adds its parcels and is filed as resolved with a note. Anything else stays open in the Inbox, so nothing
is lost: add the tracking number yourself, or give the order its number for the next email. Emails never mark anything as
received. Tracking numbers are taken from carrier links, from text such as "Tracking number:", and from formats only one
carrier uses.
