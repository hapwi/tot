# Upgrade data

These are synthetic records from an isolated 2.30.2 installation at source
revision `9a15b1393` with a scripted provider and two empty Git repositories.
The SQL keeps the saved schemas, event stream and projections. It omits
generated search indexes, authentication tables and unrelated providers.
Expired credentials are placeholders. Scheduled times are in the future so
the scheduler cannot consume the fixtures. The test substitutes its own
temporary directory for `@ROOT@`.

`expected.json` contains the independently recorded public results, persona
files and scripted provider history. The packaged Blood host must import
these records, resume the correct conversations, stop interrupted work and
leave the original database files intact. Run
`backend/blood/test-packaging.sh upgrade /absolute/path/to/host-bundle` on Linux.
