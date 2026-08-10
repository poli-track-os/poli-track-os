# Evidence seeding and coverage

## 2026-08-02 Wikidata seed

The first `wikidata_business_links` seed was collected and written through the
loopback-only Tor collector. It did not publish facts. It created hidden
`relationships.pending_review=true` candidates and one pending `review_queue`
row per candidate.

| Measure | Result |
|---|---:|
| Politicians in the live roster | 11,296 |
| Deterministically resolved to Wikidata | 10,441 |
| Unresolved identities | 853 |
| Missing canonical entity ID | 2 |
| Politicians with a selected candidate | 786 |
| Employer/career candidates | 1,068 |
| Board-member candidates | 14 |
| Total hidden candidates | 1,082 |
| Generic ownership candidates | 0 |

The complete report is
`data/wikidata-business-links/live/2026-08-02-applied/collection-report.json`.
Raw responses, normalized candidates, and the unresolved-identity file are
private mode-`0600` artifacts below the same directory.

The collector intentionally excludes generic Wikidata `P1830` ownership. A dry
run showed that it mixes companies with real estate, pets, books, and other
objects. Company ownership and investment assertions require company filings or
another predicate-specific registry source.

Likewise, an absent Wikidata end date is not evidence that a relationship is
active. Every stored context says this explicitly. Reviewers must verify dates,
identity, organization type, and primary-source support before approval.

## Reproduce safely

Start and verify the isolated Tor client:

```bash
docker compose -f infrastructure/onion/compose.yaml --profile collector up -d --build collector-tor
curl --socks5-hostname 127.0.0.1:19050 https://check.torproject.org/api/ip
```

Run a dry collection before applying it:

```bash
npx tsx scripts/collect-wikidata-business-links.ts \
  --limit all \
  --tor-socks 127.0.0.1:19050 \
  --output data/wikidata-business-links/live/YYYY-MM-DD-dry-run
```

After reading the report and representative full records, add `--apply`. The
apply path is idempotent and repairs missing review-queue rows on replay.

## What “global coverage” currently means

`data/source-catalog/influence-public-record-sources.json` names 20 source
definitions across 193 country entries. Most countries still have only the
global OpenCorporates, OpenSanctions, and Wikidata references. A catalog entry
does not mean its data has been collected, licensed for redistribution, linked
to every politician, or reviewed.

Do not run older collectors under the assumption that they inherit the new Tor
transport. Each collector must be migrated and tested independently. The next
safe expansion order is:

1. Resolve the 853 identity gaps using exact official identifier crosswalks,
   such as Wikidata MEP directory ID `P1186` and Portuguese parliament ID
   `P6199`; do not auto-match names alone.
2. Add official company officers, shareholdings, and beneficial-ownership
   sources jurisdiction by jurisdiction, with terms and redistribution policy
   recorded before collection.
3. Connect existing official lobbying, campaign-finance, securities, and public
   procurement collectors through the Tor transport.
4. Create indirect paths only as derived, reversible candidates over reviewed
   direct claims. Shared employment or board membership is not proof of
   influence, coordination, or wrongdoing.

The Parltrack activity collector is now an exception to that warning: it uses
the same loopback-only Tor boundary and refuses direct collection unless the
operator passes `--allow-direct-network`. Production scheduling runs on a
GitHub-hosted runner so the operator's residential address is not disclosed to
Parltrack. Other collectors remain subject to the warning above until each one
is independently migrated and tested.

Wikidata structured data is CC0 and its API guidance requires an identifying
user agent, bounded requests, and backoff. OpenCorporates access requires an API
token and carries usage conditions. OpenSanctions bulk/public use must comply
with its applicable license. These are source-policy constraints, not technical
details to bypass.
