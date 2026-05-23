# PostHog Identity Repair

AgentRail telemetry uses an anonymous `inst_<24 hex chars>` install ID as the PostHog `distinct_id`.
Older CLI builds regenerated that ID during repeated setup flows, so one real install could appear as many
PostHog people.

## Forward Fix

Release a CLI build that:

- persists a home-scoped `telemetry-identity.json` file under the AgentRail home directory;
- imports a valid existing `config.json.telemetry.installId` into that identity file;
- reuses that identity for later `agentrail init` runs;
- reports the package version from the current package metadata.

Users must update before their future telemetry becomes stable:

```sh
npm install -g @agentrail-core/cli@latest
```

## Historical Repair

PostHog can merge the known duplicate distinct IDs for a real install into one person by sending a
`$merge_dangerously` capture event for each duplicate ID pair. Use this only after grouping IDs with
strong evidence, such as the same time window, platform, AgentRail version, and geo/IP-derived cluster.

Example payload shape:

```json
{
  "event": "$merge_dangerously",
  "distinct_id": "inst_canonical0000000000000000",
  "properties": {
    "$distinct_ids": [
      "inst_canonical0000000000000000",
      "inst_duplicate0000000000000000"
    ]
  }
}
```

After merging, verify against person resolution, not a raw event export label. Historical event rows can
still display their original `distinct_id`/person-looking label even after the person now owns many
distinct IDs.

Recommended verification:

- In PostHog Persons, check the canonical person has all expected distinct IDs.
- In HogQL, group by geo cluster and count distinct current person IDs for recent AgentRail events.
- Treat exported `Person.display_name` values from old raw rows as historical labels, not proof that the
merge failed.

## Operational Notes

- Keep the old-to-canonical mapping in a private incident note so the merge can be audited.
- Do not merge across weak clusters. A bad merge is harder to recover from than leaving duplicate people.
- Once users update, do not keep repairing new `inst_*` churn manually. New churn means the CLI identity
fix is not working or users are still on an older build.
