# Exports

hemovane can send its readings to other systems while it runs with `--serve` or `--quiet`. Each destination is one section of the settings file:

```ini
[export readings]
kind = postgres
host = db.example.com
database = readings
user = monitor
password_file = /etc/hemovane/database-password
interval = 10
only = cpu, mem, network
```

Up to 16 sections are allowed. Nothing is sent unless you add one.

## Settings every kind accepts

| Setting | Meaning |
|---|---|
| `kind` | one of the kinds below |
| `interval` | seconds between batches, 1 to 3600 (default 10). A batch is never sent more often than hemovane reads the machine. |
| `only` | the readings to send, by the names `hemovane --list` prints |
| `skip` | fields to leave out, such as `status` or `cpu.guest` |
| `programs` | also send totals for these programs, up to 50; `*` matches any text |

Command lines, user names and free text are never sent. A reading the machine does not offer is left out, not sent as zero.

## Kinds

| Kind | Address | Needs | Notes |
|---|---|---|---|
| `influxdb` | `url` | `database` | InfluxDB 1 |
| `influxdb2` | `url` | `database` (bucket), `org`, `token_file` | |
| `influxdb3` | `url` | `database` | creates the database when the server allows it |
| `postgres`, `timescaledb` | `host` | `user` | one table per reading, created and extended as needed |
| `clickhouse` | `url` | `database` | the table must exist, see below |
| `duckdb` | | `database` (a file) | needs the `duckdb` program |
| `mongodb` | `host` | `database` | one collection per reading |
| `couchdb` | `url` | `database` | the database must exist |
| `elasticsearch` | `url` | `database` (index) | |
| `cassandra` | `host` | `database` (keyspace), `topic` (table) | the keyspace must exist |
| `opentsdb` | `url` | | numbers only |
| `graphite`, `statsd`, `riemann` | `host` | | numbers only |
| `kafka` | `host` | `topic` | partition 0 of one broker |
| `rabbitmq` | `host` | `user`, `topic` | `exchange` publishes to an exchange instead of a queue |
| `mqtt`, `nats` | `host` | | `topic` defaults to `hemovane` |
| `zeromq` | `host` | `topic` | `listen = yes` waits for subscribers instead of connecting |
| `http` | `url` | | posts each batch as JSON |
| `graph` | | `database` (a folder) | SVG charts of the last hour |

`port` changes the usual port. `user` with `password_file`, or `token_file`, signs in. Those files must be private (`chmod 600`).

The ClickHouse table needs these columns:

```sql
CREATE TABLE hemovane (ts UInt64, host String, reading String, item String,
  field String, number Nullable(Float64), label Nullable(String))
ENGINE = MergeTree ORDER BY (reading, item, field, ts);
```

## When a destination does not answer

hemovane tries again after 5 seconds, then waits longer each time, up to 5 minutes. Only the newest batch is kept meanwhile, so a long outage leaves a gap instead of using memory. The web page and `/api/5/export` show the state of every destination.

## Encryption

Kinds with a `url` accept `https://` and use `curl` for it. The others are not encrypted. PostgreSQL and MongoDB prove the password without sending it. Kafka, and PostgreSQL servers that ask for a plain password, need `allow_plain = yes`. RabbitMQ, Cassandra, MQTT, NATS and plain HTTP send it readable. Keep all of these on a network you trust.

## Files and Prometheus

`--export FILE` appends a summary of each reading to a CSV or JSON lines file, without a settings file. Prometheus reads `/metrics` from the web server.
